import { MessMealEntity } from "../entities/MessMealEntity";

export interface ResolvedMealQuery {
	mealDate: string;
	mealSlot?: string;
	vendor?: string;
}

export interface MessMealRepositoryPort {
	rollbackRevokedMeals(targetMessageId: string, maxDepth?: number): Promise<number>;
	getResolvedMeal(query: ResolvedMealQuery): Promise<MessMealEntity | null>;
	getActiveMealsForDate(mealDate: string): Promise<MessMealEntity[]>;
}
