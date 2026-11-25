/**
 * Socket connectivity and operational status report.
 */
export interface ConnectionStatus {
	isConnected: boolean;
	phoneNumber?: string;
	targetBotJid: string;
	targetGroupJid: string;
	authDir: string;
	logFile: string;
	uptimeSeconds: number;
}
