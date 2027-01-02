import * as React from "react"
import { Switch as SwitchPrimitive } from "radix-ui"

import { cn } from "@/lib/utils"

function Switch({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default"
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch inline-flex min-h-(--joy-control-sm) min-w-(--joy-control-sm) shrink-0 items-center justify-center rounded-full bg-transparent outline-none disabled:cursor-not-allowed disabled:opacity-45",
        className
      )}
      {...props}
    >
      <span
        data-slot="switch-track"
        className="inline-flex shrink-0 items-center rounded-full p-0.5 transition-colors group-focus-visible/switch:outline-2 group-focus-visible/switch:outline-solid group-focus-visible/switch:outline-offset-1 group-focus-visible/switch:outline-joy-focus group-data-[size=default]/switch:h-5 group-data-[size=default]/switch:w-[34px] group-data-[size=sm]/switch:h-4 group-data-[size=sm]/switch:w-[26px] group-data-[state=checked]/switch:bg-joy-accent group-data-[state=unchecked]/switch:bg-joy-border-strong"
      >
        <SwitchPrimitive.Thumb
          data-slot="switch-thumb"
          className={cn(
            "pointer-events-none block rounded-full bg-joy-on-accent transition-transform group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 data-[state=unchecked]:translate-x-0 group-data-[size=default]/switch:data-[state=checked]:translate-x-3.5 group-data-[size=sm]/switch:data-[state=checked]:translate-x-2.5"
          )}
        />
      </span>
    </SwitchPrimitive.Root>
  )
}

export { Switch }
