import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "radix-ui"

import { cn } from "@/lib/utils"

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md text-sm font-medium whitespace-nowrap transition-colors outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus disabled:pointer-events-none disabled:opacity-45 aria-invalid:border-joy-err [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-joy-accent text-joy-on-accent hover:bg-joy-accent-hover",
        destructive:
          "border border-joy-err text-joy-err hover:border-joy-err-fill hover:bg-joy-err-fill hover:text-joy-on-err",
        "destructive-solid":
          "bg-joy-err-fill text-joy-on-err hover:opacity-90",
        outline:
          "border border-joy-border-strong bg-joy-surface text-joy-fg hover:bg-joy-hover",
        secondary:
          "border border-joy-border-strong bg-joy-surface text-joy-fg hover:bg-joy-hover",
        ghost:
          "text-joy-fg-secondary hover:bg-joy-hover hover:text-joy-fg",
        link: "text-joy-accent-text underline-offset-4 hover:underline",
      },
      size: {
        default: "min-h-(--joy-control) px-3 py-1 has-[>svg]:px-2.5",
        xs: "min-h-(--joy-control-sm) gap-1 px-2 py-0.5 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        sm: "min-h-(--joy-control-sm) gap-1 px-2 py-0.5 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "min-h-(--joy-control-lg) px-4 py-1 text-md has-[>svg]:px-3",
        icon: "size-(--joy-control)",
        "icon-xs": "size-(--joy-control-sm) [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-(--joy-control-sm) [&_svg:not([class*='size-'])]:size-3.5",
        "icon-lg": "size-(--joy-control-lg)",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
