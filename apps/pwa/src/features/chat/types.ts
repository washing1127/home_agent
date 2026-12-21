export type ConnectionState = 'online' | 'reconnecting' | 'offline' | 'session_invalid';

export type MessageDelivery = 'transient' | 'saved' | 'send_failed';
export type AssistantState = 'streaming' | 'complete' | 'superseded' | 'failed';
export type AssistantActivity = 'replying' | 'retrying' | 'reconnecting';
export type ConfirmationStatus = 'pending' | 'approved' | 'modified' | 'rejected' | 'expired' | 'superseded';
export type TtsStatus = 'preparing' | 'ready' | 'playing' | 'paused' | 'failed';
export type AttachmentState = 'uploading' | 'stored' | 'failed';
export type TodoState = 'due' | 'overdue' | 'upcoming' | 'completed' | 'snoozed' | 'cancelled';

export interface ConfirmationCardModel {
  readonly id: string;
  readonly summary: string;
  readonly about: string;
  readonly editFields: readonly { readonly key: 'value'; readonly label: string; readonly kind: 'number'; readonly value: string; readonly minimum: number; readonly maximum: number; readonly step: number; readonly suffix: string }[];
  readonly status: ConfirmationStatus;
}

export interface MemoryCardModel {
  readonly id: string;
  readonly summary: string;
  readonly about: string;
  readonly status: 'active' | 'pending' | 'retracted' | 'rejected' | 'superseded';
}

export interface TtsModel {
  readonly status: TtsStatus;
}

export interface MessageAttachment {
  readonly id: string;
  readonly fileName: string;
  readonly mediaType: string;
}

export interface ChatMessage {
  readonly attachments?: readonly MessageAttachment[];
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'system';
  readonly text: string;
  readonly createdAt?: string;
  readonly delivery: MessageDelivery;
  readonly files?: readonly AttachmentModel[];
  readonly waiting?: boolean;
  readonly assistantState?: AssistantState;
  readonly confirmation?: ConfirmationCardModel;
  readonly memory?: MemoryCardModel;
  readonly tts?: TtsModel;
}

export interface SenderView {
  readonly id: string;
  readonly displayName: string;
  readonly avatarUrl?: string | undefined;
  readonly fallbackText: string;
  readonly kind: 'member' | 'assistant' | 'system';
}

export interface AttachmentModel {
  readonly mediaType?: string;
  readonly id: string;
  readonly serverId?: string;
  readonly file?: File;
  readonly clientAttachmentKey?: string;
  readonly fileName: string;
  readonly state: AttachmentState;
  readonly error?: string;
}

export interface TodoModel {
  readonly id: string;
  readonly title: string;
  readonly timing: string;
  readonly state: TodoState;
}

export interface FavoriteControls {
  readonly selected: ReadonlySet<string>;
  readonly busy: ReadonlySet<string>;
  readonly failed: ReadonlySet<string>;
  readonly offline: boolean;
  readonly save: (id:string, value:boolean)=>Promise<void>;
}

export interface PwaUiActions {
  readonly favorites?: FavoriteControls;
  readonly playback?: ReadonlyMap<string,TtsModel>;
  readonly onSend?: (text: string) => boolean;
  readonly onRetryMessage?: (id: string) => void;
  readonly onCancelMessage?: (id: string) => void;
  readonly onLogin?: (username: string) => void | Promise<void>;
  readonly onLogout?: () => void | Promise<void>;
  readonly onAddAttachment?: (file?: File) => void;
  readonly onRetryAttachment?: (attachmentId: string) => void;
  readonly onRemoveAttachment?: (attachmentId: string) => void;
  readonly onConfirm?: (confirmationId: string, decision: 'approve' | 'reject') => boolean | void | Promise<boolean | void>;
  readonly onModifyConfirmation?: (confirmationId: string, fields: { value: string }) => boolean | Promise<boolean>;
  readonly onTodoAction?: (todoId: string, action: 'complete' | 'snooze') => void;
  readonly onTtsAction?: (messageId: string, action: 'request' | 'pause' | 'resume' | 'stop') => void;
  readonly onFontScaleChange?: (value: 'system' | 'standard' | 'large' | 'extra_large') => void;
  readonly onAvatarChange?: (target: 'self' | 'assistant', file: File) => void;
  readonly onEditMemory?: (memoryId: string) => void;
  readonly onRetractMemory?: (memoryId: string) => void;
  readonly onSaveMemory?: (input:{memoryId:string;expectedVersion:number;fields:Record<string,string>;reason:string})=>void;
  readonly onCloseMemoryEditor?:()=>void;
}
