import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center gap-1 rounded-sm border border-transparent px-1.5 py-0.5 text-xs font-medium whitespace-nowrap outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        default: "bg-joy-accent-soft-bg text-joy-accent-text",
        secondary: "border-joy-border-strong text-joy-muted",
        outline: "border-joy-border-strong text-joy-muted",
        destructive: "bg-joy-err-soft-bg text-joy-err-text",
        err: "bg-joy-err-soft-bg text-joy-err-text",
        ok: "bg-joy-ok-soft-bg text-joy-ok-text",
        warn: "bg-joy-warn-soft-bg text-joy-warn-text",
        count:
          "h-4.5 min-w-4.5 justify-center rounded-full bg-joy-accent px-1.5 text-joy-on-accent tabular-nums",
        ghost: "[a&]:hover:bg-joy-hover [a&]:hover:text-joy-fg",
        link: "text-joy-accent-text underline-offset-4 [a&]:hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
