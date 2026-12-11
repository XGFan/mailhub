import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Toggle as TogglePrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

const toggleVariants = cva(
  "inline-flex items-center justify-center gap-1.5 rounded-md text-sm font-medium whitespace-nowrap transition-colors outline-none hover:bg-joy-hover hover:text-joy-fg focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-joy-err data-[state=on]:bg-joy-selected data-[state=on]:text-joy-fg [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-transparent text-joy-muted",
        outline:
          "border border-joy-border-strong bg-joy-surface text-joy-fg hover:bg-joy-hover",
      },
      size: {
        default: "h-(--joy-control) min-w-(--joy-control) px-2.5",
        sm: "h-(--joy-control-sm) min-w-(--joy-control-sm) px-2 text-xs",
        lg: "h-(--joy-control-lg) min-w-(--joy-control-lg) px-3 text-md",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Toggle({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof TogglePrimitive.Root> &
  VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Toggle, toggleVariants }
