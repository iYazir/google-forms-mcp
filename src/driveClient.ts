import { GoogleApiError } from "./formsClient.js";

/**
 * Uses the narrow drive.file permission, so Google itself limits every call here
 * to files made with this app. Nothing else in the user's Drive is reachable.
 */
const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";
const FORM_TYPE = "application/vnd.google-apps.form";

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  trashed?: boolean;
  createdTime?: string;
  modifiedTime?: string;
}

interface Permission {
  id: string;
  type: string;
  role: string;
  view?: string;
  emailAddress?: string;
}

async function driveRequest<T>(
  accessToken: string,
  path: string,
  params: Record<string, string>,
  method = "GET",
  body?: unknown
): Promise<T> {
  const response = await fetch(`${DRIVE_FILES}${path}?${new URLSearchParams(params)}`, {
    method,
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.ok) return (response.status === 204 ? undefined : await response.json()) as T;

  const error = (
    (await response.json().catch(() => null)) as {
      error?: { message?: string; errors?: Array<{ reason?: string }> };
    } | null
  )?.error;
  const reason = error?.errors?.[0]?.reason;
  const detail =
    response.status === 404
      ? "Form not found. Listing, deleting, copying and sharing work only for forms made with this app."
      : reason === "insufficientPermissions"
        ? "The Google Drive permission is missing. Disconnect this app, connect it again, and allow it to manage the files it creates."
        : reason === "accessNotConfigured"
          ? "The Google Drive API is off. The server's owner must enable it in the Google Cloud project."
          : (error?.message ?? "Request failed.");
  throw new GoogleApiError(response.status, detail, "Google Drive");
}

const filePath = (formId: string) => `/${encodeURIComponent(formId)}`;

/** Makes sure that an ID leads to a form before anything is changed. */
async function requireForm(accessToken: string, formId: string) {
  const file = await driveRequest<DriveFile>(accessToken, filePath(formId), {
    fields: "id,name,mimeType,trashed",
  });
  if (file.mimeType !== FORM_TYPE) throw new Error("That file is not a Google Form.");
  return file;
}

export async function listForms(
  accessToken: string,
  { nameContains, inTrash = false, pageToken }: { nameContains?: string; inTrash?: boolean; pageToken?: string }
) {
  const name = nameContains?.replace(/[\\']/g, "\\$&");
  const page = await driveRequest<{ files?: DriveFile[]; nextPageToken?: string }>(accessToken, "", {
    q: `mimeType='${FORM_TYPE}' and trashed=${inTrash}${name ? ` and name contains '${name}'` : ""}`,
    orderBy: "modifiedTime desc",
    pageSize: "50",
    fields: "nextPageToken,files(id,name,createdTime,modifiedTime)",
    ...(pageToken ? { pageToken } : {}),
  });
  return {
    forms: (page.files ?? []).map(({ id, ...file }) => ({
      formId: id,
      ...file,
      editUrl: `https://docs.google.com/forms/d/${id}/edit`,
    })),
    ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}),
  };
}

export async function setFormTrashed(accessToken: string, formId: string, trashed: boolean) {
  const { name } = await requireForm(accessToken, formId);
  await driveRequest(accessToken, filePath(formId), { fields: "id" }, "PATCH", { trashed });
  return {
    formId,
    name,
    status: trashed ? "in_trash" : "restored",
    note: trashed
      ? "The form and its responses are in the Google Drive trash. Google deletes them for good after 30 days. Until then, restore brings them back."
      : "The form is back in Google Drive.",
  };
}

export async function renameFormFile(accessToken: string, formId: string, name: string) {
  await requireForm(accessToken, formId);
  await driveRequest(accessToken, filePath(formId), { fields: "id" }, "PATCH", { name });
}

export async function copyFormFile(accessToken: string, formId: string, name?: string) {
  const original = await requireForm(accessToken, formId);
  const copy = await driveRequest<DriveFile>(
    accessToken,
    `${filePath(formId)}/copy`,
    { fields: "id,name" },
    "POST",
    { name: name ?? `Copy of ${original.name}` }
  );
  return { formId: copy.id, name: copy.name };
}

/** Google drops the upload folder when a form is copied, and only its editor can restore it. */
export function uploadFolderStep(form: Record<string, unknown>): string | undefined {
  const items = (form.items ?? []) as Array<{
    questionItem?: { question?: { fileUploadQuestion?: unknown } };
  }>;
  return items.some((item) => item.questionItem?.question?.fileUploadQuestion)
    ? "This form has a file upload question. Open editUrl once and choose Restore, or the copy cannot collect responses."
    : undefined;
}

export interface SharingInput {
  editors?: string[];
  responders?: string[];
  remove?: string[];
  anyoneCanRespond?: boolean;
  sendEmail?: boolean;
  message?: string;
}

const isResponder = (p: Permission) => p.view === "published";

async function listPermissions(accessToken: string, formId: string) {
  const result = await driveRequest<{ permissions?: Permission[] }>(
    accessToken,
    `${filePath(formId)}/permissions`,
    {
      fields: "permissions(id,type,role,view,emailAddress)",
      includePermissionsForView: "published",
      pageSize: "100",
    }
  );
  return result.permissions ?? [];
}

/** Changes who can edit or answer a form, then returns who has access now. */
export async function shareForm(accessToken: string, formId: string, input: SharingInput) {
  await requireForm(accessToken, formId);
  const permissions = `${filePath(formId)}/permissions`;
  const before = await listPermissions(accessToken, formId);
  const remove = (p: Permission) =>
    driveRequest(accessToken, `${permissions}/${encodeURIComponent(p.id)}`, {}, "DELETE");
  const invite = (emailAddress: string, access: object) =>
    driveRequest(
      accessToken,
      permissions,
      {
        fields: "id",
        sendNotificationEmail: String(input.sendEmail ?? false),
        ...(input.sendEmail && input.message ? { emailMessage: input.message } : {}),
      },
      "POST",
      { type: "user", emailAddress, ...access }
    );

  // Take access away first, so a failure later never leaves more access than asked for.
  const removing = new Set((input.remove ?? []).map((email) => email.toLowerCase()));
  const found = before.filter((p) => p.emailAddress && removing.has(p.emailAddress.toLowerCase()));
  if (found.some((p) => p.role === "owner")) throw new Error("The form's owner cannot be removed.");
  for (const permission of found) await remove(permission);

  const open = before.filter((p) => p.type === "anyone" && isResponder(p));
  if (input.anyoneCanRespond === false) for (const permission of open) await remove(permission);
  if (input.anyoneCanRespond === true && open.length === 0) {
    await driveRequest(accessToken, permissions, { fields: "id" }, "POST", {
      type: "anyone",
      role: "reader",
      view: "published",
    });
  }
  for (const email of input.editors ?? []) await invite(email, { role: "writer" });
  for (const email of input.responders ?? []) await invite(email, { role: "reader", view: "published" });

  const now = await listPermissions(accessToken, formId);
  const emails = (list: Permission[]) => list.flatMap((p) => p.emailAddress ?? []);
  return {
    formId,
    owner: emails(now.filter((p) => p.role === "owner")),
    editors: emails(now.filter((p) => p.role === "writer")),
    responders: emails(now.filter(isResponder)),
    anyoneCanRespond: now.some((p) => p.type === "anyone" && isResponder(p)),
  };
}
