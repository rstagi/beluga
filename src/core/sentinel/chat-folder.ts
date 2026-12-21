/**
 * Where the Sentinel chat keeps its files in Beluga's home: its chats and their history in
 * sentinel/chat, and the folder its agent works in (sentinel/chat/work). The work folder is one of
 * the home's open folders (core/shares.ts): its agent writes its drafts and screenshots there.
 */
export const SENTINEL_CHAT_DIR = ['sentinel', 'chat'] as const;
export const SENTINEL_CHAT_WORK_DIR = [...SENTINEL_CHAT_DIR, 'work'] as const;
