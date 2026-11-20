import { MessAnnouncementEntity } from "../entities/MessAnnouncementEntity";

export interface MessAnnouncementRepositoryPort {
	getActiveAnnouncementsForDate(mealDate: string): Promise<MessAnnouncementEntity[]>;
	softDeleteByMessageId(messageId: string): Promise<number>;
	getAnnouncementByMessageId(messageId: string): Promise<MessAnnouncementEntity[]>;
}
