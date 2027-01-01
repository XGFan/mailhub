import * as React from "react"

import { cn } from "@/lib/utils"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "min-h-(--joy-control) w-full min-w-0 rounded-md border border-joy-border-strong bg-joy-surface px-2 py-1 text-(length:--joy-input-font) text-joy-fg transition-colors outline-none placeholder:text-joy-faint selection:bg-joy-accent selection:text-joy-on-accent file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-joy-fg focus-visible:border-joy-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-joy-focus disabled:cursor-not-allowed disabled:opacity-45 aria-invalid:border-joy-err",
        className
      )}
      {...props}
    />
  )
}

export { Input }
