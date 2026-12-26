/** chat/chat-context.ts — what a chat log gives the items it draws (ChatLog.tsx's createChatLog). */
import { createContext } from 'react';
import type { TimelineItem } from '../transcript.ts';

// a Desk's Reply (createChatLog's `reply`; a suggestion's pencil: its words too); none elsewhere: a pane's chat is read-only
export const ReplyTo = createContext<((quote: string, text?: string) => void) | null>(null);
// a Desk's Add to to-do (createChatLog's `todo`)
export const AddTodo = createContext<((line: string) => void) | null>(null);
// the Desk whose chat the items are of (createChatLog's `deskName`); none: a pane's
export const DeskOf = createContext<string | null>(null);
// a message shown as written, its menu's Show raw text chosen (Message.tsx's Repliable): its prose (Markdown.tsx) as its source
export const Raw = createContext(false);
// the item drawn (ChatItem): the topics it is in
export const ItemOf = createContext<TimelineItem | null>(null);
