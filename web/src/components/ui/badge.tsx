import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-none transition-colors duration-150 select-none",
  {
    variants: {
      variant: {
        default: "border-transparent bg-[#0071E3] text-white",
        secondary: "border-black/[0.06] bg-black/[0.045] text-[#1D1D1F]",
        outline: "border-black/[0.09] bg-white text-[#1D1D1F]",
        destructive: "border-transparent bg-[#FF3B30] text-white",
      },
    },
    defaultVariants: {
      variant: "secondary",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
