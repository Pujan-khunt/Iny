import type { MealSlot, ResolvedMealInfo, Vendor } from "../entities/MessMeal";

export interface GetMealQuery {
	/** ISO calendar date (YYYY-MM-DD). */
	readonly mealDate: string;
	readonly mealSlot?: MealSlot;
	readonly vendor?: Vendor;
}

/** Outbound read port for querying structured mess menu data (meals, seating details, timing extensions, and meal changes). */
export interface MessRepositoryPort {
	getResolvedMeal(query: GetMealQuery): Promise<ResolvedMealInfo>;
}
