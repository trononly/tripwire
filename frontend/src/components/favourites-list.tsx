import {
	useEffect,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent,
	type PointerEvent,
} from "react";
import { Check, GripVertical, Trash2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { favouriteInitials, moveItem } from "@/lib/favourites";
import { vibrateIfEnabled } from "@/lib/motion-settings";
import { cn } from "@/lib/utils";

export interface FavouritesListItem {
	id: string;
	name: string;
	/** Secondary line, e.g. the saved phone number or paybill account. */
	detail?: string;
}

export interface FavouritesListProps {
	items: FavouritesListItem[];
	loading?: boolean;
	/** Open this row's editor as soon as the list shows (chip long press). */
	focusId?: string | null;
	onRename: (id: string, name: string) => Promise<boolean>;
	onRemove: (id: string) => Promise<boolean>;
	onReorder: (ids: string[]) => Promise<boolean>;
}

interface DragState {
	id: string;
	index: number;
	target: number;
	startY: number;
	startCenter: number;
	offsetY: number;
	height: number;
	/** Row centres captured when the drag started; transforms must not feed back. */
	centers: number[];
}

interface HoldState {
	id: string;
	index: number;
	pointerId: number;
	startX: number;
	startY: number;
	startCenter: number;
	height: number;
	centers: number[];
	/** The hold has become a press-and-hold; release now opens the editor. */
	armed: boolean;
	/** A pointer move has turned the hold into a reorder drag. */
	dragging: boolean;
	timer: number | null;
}

const HOLD_MS = 450;
/** Moving this far before the hold fires means the user is scrolling. */
const CANCEL_PX = 12;
/** A mouse can start dragging without waiting out the hold. */
const MOUSE_DRAG_PX = 6;
/** Ignore the small jitter of a held finger so a hold still opens the editor. */
const DRAG_START_PX = 4;

function startsOnControl(
	target: EventTarget | null,
	row: EventTarget | null,
): boolean {
	const control = (target as HTMLElement | null)?.closest(
		"button, a, input, select, textarea",
	);
	return control !== null && control !== row;
}

/**
 * The saved list shared by the Send and Lipa sheets. There is no reorder
 * mode: press and hold a row to pick it up and drag, or release the hold to
 * open its inline rename/remove controls. Dropping writes the new order
 * immediately. Mouse users drag on the first move and right-click to edit.
 * Arrow keys on a focused row move it for keyboard users.
 */
export function FavouritesList({
	items,
	loading = false,
	focusId,
	onRename,
	onRemove,
	onReorder,
}: FavouritesListProps) {
	const [order, setOrder] = useState(items);
	const [savingOrder, setSavingOrder] = useState(false);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editName, setEditName] = useState("");
	const [confirmId, setConfirmId] = useState<string | null>(null);
	const [removingId, setRemovingId] = useState<string | null>(null);
	const [drag, setDrag] = useState<DragState | null>(null);
	const [armedId, setArmedId] = useState<string | null>(null);
	const listRef = useRef<HTMLUListElement | null>(null);
	const sectionRef = useRef<HTMLElement | null>(null);
	const holdRef = useRef<HoldState | null>(null);
	const dragRef = useRef<DragState | null>(null);
	const focusHandled = useRef<string | null>(null);

	useEffect(() => {
		setOrder(items);
		applyDrag(null);
	}, [items]);

	useEffect(() => {
		if (!focusId) {
			focusHandled.current = null;
			return;
		}
		if (focusHandled.current === focusId) return;
		const item = items.find((candidate) => candidate.id === focusId);
		if (!item) return;
		focusHandled.current = focusId;
		startEditing(item);
	}, [focusId, items]);

	// A held row owns the gesture once armed. Without this non-passive
	// listener the sheet would start scrolling on the first vertical move
	// and the browser would cancel the drag.
	useEffect(() => {
		const section = sectionRef.current;
		if (!section) return;
		const onTouchMove = (event: TouchEvent) => {
			if (!holdRef.current?.armed && !dragRef.current) return;
			event.preventDefault();
			event.stopPropagation();
		};
		section.addEventListener("touchmove", onTouchMove, { passive: false });
		return () => section.removeEventListener("touchmove", onTouchMove);
	}, []);

	useEffect(() => {
		return () => {
			const hold = holdRef.current;
			if (hold?.timer !== null && hold?.timer !== undefined) {
				window.clearTimeout(hold.timer);
			}
			holdRef.current = null;
			dragRef.current = null;
		};
	}, []);

	function applyDrag(next: DragState | null) {
		dragRef.current = next;
		setDrag(next);
	}

	async function persistOrder(next: FavouritesListItem[]) {
		if (next === order) return;
		setOrder(next);
		setSavingOrder(true);
		const ok = await onReorder(next.map((item) => item.id));
		setSavingOrder(false);
		if (!ok) setOrder(items);
	}

	function startEditing(item: FavouritesListItem) {
		setEditingId(item.id);
		setEditName(item.name);
		setConfirmId(null);
	}

	async function saveRename(id: string) {
		const clean = editName.trim();
		if (!clean) return;
		if (await onRename(id, clean)) setEditingId(null);
	}

	async function remove(id: string) {
		setRemovingId(id);
		const ok = await onRemove(id);
		setRemovingId(null);
		if (ok) setConfirmId(null);
	}

	function clearHoldTimer(hold: HoldState) {
		if (hold.timer !== null) {
			window.clearTimeout(hold.timer);
			hold.timer = null;
		}
	}

	function cancelHold() {
		const hold = holdRef.current;
		if (!hold) return;
		clearHoldTimer(hold);
		holdRef.current = null;
	}

	function holdRows(): number[] {
		return Array.from(listRef.current?.children ?? []).map((child) => {
			const box = child.getBoundingClientRect();
			return box.top + box.height / 2;
		});
	}

	function makeDrag(hold: HoldState): DragState {
		return {
			id: hold.id,
			index: hold.index,
			target: hold.index,
			startY: hold.startY,
			startCenter: hold.startCenter,
			offsetY: 0,
			height: hold.height,
			centers: hold.centers,
		};
	}

	function pointDrag(base: DragState, clientY: number): DragState {
		const offsetY = clientY - base.startY;
		const center = base.startCenter + offsetY;

		// Snap to the nearest original row centre. Using captured centres
		// keeps the calculation stable while the other rows are transformed.
		let target = base.index;
		let nearest = Math.abs((base.centers[base.index] ?? center) - center);
		base.centers.forEach((rowCenter, index) => {
			const distance = Math.abs(rowCenter - center);
			if (distance < nearest) {
				nearest = distance;
				target = index;
			}
		});

		return { ...base, offsetY, target };
	}

	function startDrag(e: PointerEvent<HTMLLIElement>, index: number) {
		if (savingOrder || e.button !== 0) return;
		if (startsOnControl(e.target, e.currentTarget)) return;
		const row = e.currentTarget;
		const rect = row.getBoundingClientRect();
		if (rect.height <= 0) return;

		cancelHold();
		const hold: HoldState = {
			id: order[index].id,
			index,
			pointerId: e.pointerId,
			startX: e.clientX,
			startY: e.clientY,
			startCenter: rect.top + rect.height / 2,
			height: rect.height,
			centers: holdRows(),
			armed: false,
			dragging: false,
			timer: null,
		};
		holdRef.current = hold;
		hold.timer = window.setTimeout(() => {
			if (holdRef.current !== hold) return;
			hold.timer = null;
			hold.armed = true;
			setArmedId(hold.id);
			vibrateIfEnabled(10);
		}, HOLD_MS);

		try {
			row.setPointerCapture(e.pointerId);
		} catch {
			/* pointer already gone */
		}
	}

	function moveDrag(e: PointerEvent<HTMLLIElement>) {
		const hold = holdRef.current;
		if (!hold || hold.pointerId !== e.pointerId) return;
		const distance = Math.hypot(
			e.clientX - hold.startX,
			e.clientY - hold.startY,
		);

		if (!hold.armed) {
			if (e.pointerType === "mouse") {
				if (distance <= MOUSE_DRAG_PX) return;
				// Desktop can drag immediately; waiting out the hold only feels slow.
				clearHoldTimer(hold);
				hold.armed = true;
			} else {
				// A finger moving before the hold is scrolling, not dragging.
				if (distance > CANCEL_PX) cancelHold();
				return;
			}
		} else if (!hold.dragging && distance < DRAG_START_PX) {
			return;
		}

		e.preventDefault();
		hold.dragging = true;
		setArmedId(null);
		const base = dragRef.current ?? makeDrag(hold);
		applyDrag(pointDrag(base, e.clientY));
	}

	function finishDrag(e: PointerEvent<HTMLLIElement>) {
		const hold = holdRef.current;
		if (!hold || hold.pointerId !== e.pointerId) return;
		clearHoldTimer(hold);
		holdRef.current = null;
		setArmedId(null);

		try {
			if (e.currentTarget.hasPointerCapture(e.pointerId)) {
				e.currentTarget.releasePointerCapture(e.pointerId);
			}
		} catch {
			/* pointer already gone */
		}

		const active = dragRef.current;
		if (active) {
			applyDrag(null);
			if (active.target === active.index) return;
			vibrateIfEnabled(6);
			void persistOrder(moveItem(order, active.index, active.target));
			return;
		}

		if (!hold.armed) return;
		const item = order[hold.index];
		if (item) {
			vibrateIfEnabled(6);
			startEditing(item);
		}
	}

	function cancelDrag(e: PointerEvent<HTMLLIElement>) {
		const hold = holdRef.current;
		if (!hold || hold.pointerId !== e.pointerId) return;
		cancelHold();
		setArmedId(null);
		applyDrag(null);
	}

	function nudge(index: number, delta: number) {
		if (savingOrder) return;
		const target = index + delta;
		if (target < 0 || target >= order.length) return;
		void persistOrder(moveItem(order, index, target));
	}

	function rowStyle(index: number): CSSProperties | undefined {
		if (!drag) return undefined;
		if (index === drag.index) {
			return {
				transform: `translateY(${drag.offsetY}px)`,
				transition: "none",
				position: "relative",
				zIndex: 20,
			};
		}
		let shift = 0;
		if (drag.target < drag.index && index >= drag.target && index < drag.index) {
			shift = drag.height;
		} else if (
			drag.target > drag.index &&
			index > drag.index &&
			index <= drag.target
		) {
			shift = -drag.height;
		}
		return {
			transform: shift === 0 ? undefined : `translateY(${shift}px)`,
			transition: "transform 160ms ease",
			position: "relative",
		};
	}

	return (
		// The list owns press, hold and drag. Keep Vaul out of the gesture so a
		// downward item drag never becomes a swipe-to-dismiss.
		<section
			ref={sectionRef}
			className="space-y-2"
			data-vaul-no-drag=""
		>
			<div className="flex items-center justify-between gap-2">
				<span className="text-sm font-medium">Saved</span>
				<span
					className="text-[11px] text-muted-foreground"
					aria-live="polite"
				>
					{savingOrder
						? "Saving…"
						: drag
							? "Drop to save"
							: order.length > 0
								? "Hold to edit or reorder"
								: ""}
				</span>
			</div>

			{loading ? (
				<p className="rounded-xl border p-4 text-center text-xs text-muted-foreground">
					Loading…
				</p>
			) : order.length === 0 ? (
				<p className="rounded-xl border border-dashed p-4 text-center text-xs text-muted-foreground">
					No favourites yet
				</p>
			) : (
				<ul ref={listRef} className="divide-y rounded-xl border">
					{order.map((item, index) => {
						const dragging = drag?.index === index;
						const armed = armedId === item.id;
						return (
							<li
								key={item.id}
								style={rowStyle(index)}
								tabIndex={
									editingId === item.id || confirmId === item.id ? -1 : 0
								}
								aria-label={`${item.name}. Hold or press Enter to edit; arrow keys reorder.`}
								onPointerDown={(e) => startDrag(e, index)}
								onPointerMove={moveDrag}
								onPointerUp={finishDrag}
								onPointerCancel={cancelDrag}
								onLostPointerCapture={() => {
									if (!holdRef.current) return;
									cancelHold();
									setArmedId(null);
									applyDrag(null);
								}}
								onContextMenu={(e) => {
									if (startsOnControl(e.target, e.currentTarget)) return;
									e.preventDefault();
									startEditing(item);
								}}
								onKeyDown={(e: KeyboardEvent<HTMLLIElement>) => {
									if (e.target !== e.currentTarget) return;
									if (e.key === "ArrowUp" || e.key === "ArrowDown") {
										e.preventDefault();
										nudge(index, e.key === "ArrowUp" ? -1 : 1);
									}
									if (e.key === "Enter" || e.key === " ") {
										e.preventDefault();
										startEditing(item);
									}
								}}
								className={cn(
									"flex select-none items-center gap-2 px-3 py-1.5",
									armed && "bg-muted/60",
									dragging && "bg-background shadow-lg",
								)}
							>
								<span
									className="flex size-9 shrink-0 items-center justify-center rounded-[10px] bg-accent text-xs font-normal text-accent-foreground"
									aria-hidden
								>
									{favouriteInitials(item.name)}
								</span>

								{editingId === item.id ? (
									<>
										<Input
											aria-label={`Rename ${item.name}`}
											className="min-w-0 flex-1 rounded-lg"
											value={editName}
											maxLength={60}
											autoFocus
											onChange={(e) => setEditName(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter") {
													e.preventDefault();
													void saveRename(item.id);
												}
												if (e.key === "Escape") setEditingId(null);
											}}
										/>
										<Button
											type="button"
											size="icon-sm"
											variant="ghost"
											aria-label="Save name"
											onClick={() => void saveRename(item.id)}
										>
											<Check className="size-4" aria-hidden />
										</Button>
										<Button
											type="button"
											size="icon-sm"
											variant="ghost"
											aria-label={`Remove ${item.name}`}
											className="text-muted-foreground hover:text-destructive"
											onClick={() => {
												setConfirmId(item.id);
												setEditingId(null);
											}}
										>
											<Trash2 className="size-4" aria-hidden />
										</Button>
										<Button
											type="button"
											size="icon-sm"
											variant="ghost"
											aria-label="Cancel rename"
											onClick={() => setEditingId(null)}
										>
											<X className="size-4" aria-hidden />
										</Button>
									</>
								) : confirmId === item.id ? (
									<>
										<span className="min-w-0 flex-1">
											<span className="block truncate text-sm font-medium">
												{item.name}
											</span>
											<span className="text-xs text-muted-foreground">
												Remove this favourite?
											</span>
										</span>
										<Button
											type="button"
											size="xs"
											variant="destructive"
											disabled={removingId === item.id}
											onClick={() => void remove(item.id)}
										>
											Remove
										</Button>
										<Button
											type="button"
											size="icon-sm"
											variant="ghost"
											aria-label="Keep favourite"
											onClick={() => setConfirmId(null)}
										>
											<X className="size-4" aria-hidden />
										</Button>
									</>
								) : (
									<>
										<span className="min-w-0 flex-1">
											<span className="block truncate text-sm font-medium">
												{item.name}
											</span>
											{item.detail && (
												<span className="block truncate text-xs text-muted-foreground">
													{item.detail}
												</span>
											)}
										</span>
										<GripVertical
											className="size-4 shrink-0 text-muted-foreground/60"
											aria-hidden
										/>
									</>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}

export default FavouritesList;
