export type MealSlot = "breakfast" | "lunch" | "dinner";
export type MessVendor = "cheftalk_regular" | "cheftalk_jain" | "tcb";
export type MessMealStatus = "active" | "superseded" | "deleted";

export interface MessMealEntityProps {
	id?: number | null;
	mealDate: string;
	mealSlot: MealSlot;
	vendor: MessVendor;
	items: string[];
	sourceMessageId: string;
	status?: MessMealStatus;
	supersededBy?: string | null;
	ingestedAt?: Date;
	retiredAt?: Date | null;
}

export class MessMealEntity {
	public readonly id: number | null;
	public readonly mealDate: string;
	public readonly mealSlot: MealSlot;
	public readonly vendor: MessVendor;
	public readonly items: readonly string[];
	public readonly sourceMessageId: string;
	public readonly status: MessMealStatus;
	public readonly supersededBy: string | null;
	public readonly ingestedAt: Date;
	public readonly retiredAt: Date | null;

	constructor(props: MessMealEntityProps) {
		if (!props.items || props.items.length === 0) {
			throw new Error("A meal must contain at least one dish item");
		}
		this.id = props.id ?? null;
		this.mealDate = props.mealDate;
		this.mealSlot = props.mealSlot;
		this.vendor = props.vendor;
		this.items = Object.freeze([...props.items]);
		this.sourceMessageId = props.sourceMessageId;
		this.status = props.status ?? "active";
		this.supersededBy = props.supersededBy ?? null;
		this.ingestedAt = props.ingestedAt ?? new Date();
		this.retiredAt = props.retiredAt ?? null;
	}
}
