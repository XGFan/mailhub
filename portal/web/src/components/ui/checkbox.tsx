import * as React from "react"
import { Check } from "lucide-react"
import { Checkbox as CheckboxPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        "peer group/checkbox inline-flex size-6 min-h-6 min-w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm p-1 outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus disabled:cursor-not-allowed disabled:opacity-45",
        className
      )}
      {...props}
    >
      <span
        data-slot="checkbox-box"
        className="flex size-4 items-center justify-center rounded-sm border border-joy-border-strong bg-joy-surface text-joy-on-accent transition-colors group-hover/checkbox:border-joy-accent/70 group-data-[state=checked]/checkbox:border-joy-accent group-data-[state=checked]/checkbox:bg-joy-accent"
      >
        <CheckboxPrimitive.Indicator
          data-slot="checkbox-indicator"
          className="flex items-center justify-center text-current"
        >
          <Check className="size-3 stroke-[2.5]" aria-hidden />
        </CheckboxPrimitive.Indicator>
      </span>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
