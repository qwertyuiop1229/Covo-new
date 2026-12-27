export const ATTACHMENT_TAG_BYTES = 16;
export const DM_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024 - ATTACHMENT_TAG_BYTES;
export const CHAT_ATTACHMENT_MAX_BYTES = 48 * 1024 * 1024;
export const CHAT_ATTACHMENT_BATCH = 5;
export const ATTACHMENT_PREVIEW_MAX_BYTES = 32 * 1024;
export const DM_ATTACHMENT_TTL_SECONDS = 3 * 24 * 60 * 60;
export const attachmentIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
