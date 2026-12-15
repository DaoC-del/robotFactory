/** Who a QQ message is addressed to / came from. */
export interface ChatTarget {
  userId: number;
  groupId?: number;
}

export interface ChatMessage extends ChatTarget {
  text: string;
}

export const MAX_INPUT = 512;
export const MAX_REPLY = 1500;
