"use client"

import * as React from "react"
import { ToggleGroup as ToggleGroupPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

type ToggleGroupVariants = {
  variant?: "default" | "outline" | null
  size?: "default" | "sm" | "lg" | null
}

const ToggleGroupContext = React.createContext<
  ToggleGroupVariants & {
    spacing?: number
  }
>({
  size: "default",
  variant: "default",
  spacing: 0,
})

function ToggleGroup({
  className,
  variant,
  size,
  spacing = 0,
  children,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Root> &
  ToggleGroupVariants & {
    spacing?: number
  }) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      data-variant={variant}
      data-size={size}
      data-spacing={spacing}
      style={{ "--gap": spacing } as React.CSSProperties}
      className={cn(
        "group/toggle-group inline-flex min-h-(--joy-control) w-fit items-stretch gap-[--spacing(var(--gap))] rounded-md bg-joy-hover p-0.5 data-[size=sm]:min-h-(--joy-control-sm) data-[size=lg]:min-h-(--joy-control-lg)",
        className
      )}
      {...props}
    >
      <ToggleGroupContext.Provider value={{ variant, size, spacing }}>
        {children}
      </ToggleGroupContext.Provider>
    </ToggleGroupPrimitive.Root>
  )
}

function ToggleGroupItem({
  className,
  children,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof ToggleGroupPrimitive.Item> &
  ToggleGroupVariants) {
  const context = React.useContext(ToggleGroupContext)

  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      data-variant={context.variant || variant}
      data-size={context.size || size}
      data-spacing={context.spacing}
      className={cn(
        "inline-flex w-auto min-w-0 shrink-0 self-stretch items-center justify-center gap-1.5 rounded-sm border border-transparent bg-transparent px-2.5 py-0.5 text-sm font-medium whitespace-nowrap text-joy-muted transition-colors outline-none hover:text-joy-fg focus:z-10 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus disabled:pointer-events-none disabled:opacity-45 data-[size=sm]:px-2 data-[size=sm]:py-0 data-[size=sm]:text-xs data-[state=on]:border-joy-border-strong data-[state=on]:bg-joy-surface data-[state=on]:text-joy-fg [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {children}
    </ToggleGroupPrimitive.Item>
  )
}

export { ToggleGroup, ToggleGroupItem }
