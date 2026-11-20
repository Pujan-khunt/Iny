export type MessInboxStatus = "queued" | "processing" | "completed" | "failed" | "deleted";
export type MessInboxMessageType = "text" | "media";

export interface MessInboxJobProps {
	id: string | number;
	messageId: string;
	senderJid: string;
	messageType: MessInboxMessageType;
	textBody: string | null;
	mediaBuffer: Buffer | null;
	mediaMimeType: string | null;
	mediaFilename?: string | null;
	sentAt: Date;
	attemptCount: number;
	status: MessInboxStatus;
	errorMessage?: string | null;
}

export class MessInboxJob {
	public readonly id: string | number;
	public readonly messageId: string;
	public readonly senderJid: string;
	public readonly messageType: MessInboxMessageType;
	public readonly textBody: string | null;
	public readonly mediaBuffer: Buffer | null;
	public readonly mediaMimeType: string | null;
	public readonly mediaFilename: string | null;
	public readonly sentAt: Date;
	public readonly attemptCount: number;
	public readonly status: MessInboxStatus;
	public readonly errorMessage: string | null;

	constructor(props: MessInboxJobProps) {
		this.id = props.id;
		this.messageId = props.messageId;
		this.senderJid = props.senderJid;
		this.messageType = props.messageType;
		this.textBody = props.textBody;
		this.mediaBuffer = props.mediaBuffer;
		this.mediaMimeType = props.mediaMimeType;
		this.mediaFilename = props.mediaFilename ?? null;
		this.sentAt = props.sentAt;
		this.attemptCount = props.attemptCount;
		this.status = props.status;
		this.errorMessage = props.errorMessage ?? null;
	}
}

export type InboundMessJob = MessInboxJob;
