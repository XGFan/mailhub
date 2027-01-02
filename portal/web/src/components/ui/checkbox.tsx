import * as React from "react"
import { CheckIcon } from "lucide-react"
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
        "peer group/checkbox inline-flex min-h-(--joy-control-sm) min-w-(--joy-control-sm) shrink-0 cursor-pointer items-center justify-center rounded-sm bg-transparent outline-none disabled:cursor-not-allowed disabled:opacity-45",
        className
      )}
      {...props}
    >
      <span
        data-slot="checkbox-box"
        className="inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-joy-border-strong bg-joy-surface text-joy-on-accent transition-colors group-focus-visible/checkbox:outline-2 group-focus-visible/checkbox:outline-solid group-focus-visible/checkbox:outline-offset-1 group-focus-visible/checkbox:outline-joy-focus group-data-[state=checked]/checkbox:border-joy-accent group-data-[state=checked]/checkbox:bg-joy-accent"
      >
        <CheckboxPrimitive.Indicator
          data-slot="checkbox-indicator"
          className="flex items-center justify-center text-current"
        >
          <CheckIcon className="size-3.5 stroke-[2.5]" />
        </CheckboxPrimitive.Indicator>
      </span>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
