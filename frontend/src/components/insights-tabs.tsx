import { Link, useLocation } from "react-router-dom";

import { cn } from "@/lib/utils";

const TABS = [
	{ to: "/insights", label: "Insights" },
	{ to: "/categories", label: "Categories" },
] as const;

export function InsightsTabs() {
	const { pathname } = useLocation();
	return (
		<div
			className="flex gap-1 rounded-[10px] border bg-muted p-1"
			role="tablist"
			aria-label="Analysis"
		>
			{TABS.map((tab) => {
				const active = pathname === tab.to;
				return (
					<Link
						key={tab.to}
						to={tab.to}
						role="tab"
						aria-selected={active}
						className={cn(
							"flex min-h-10 flex-1 items-center justify-center rounded-lg px-3 text-sm font-medium transition-colors",
							active
								? "bg-card text-foreground shadow-sm"
								: "text-muted-foreground hover:text-foreground",
						)}
					>
						{tab.label}
					</Link>
				);
			})}
		</div>
	);
}
