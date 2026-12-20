import * as React from "react"
import { cn } from "cn"
import {
  Tooltip as TooltipPrimitive,
  TooltipTrigger as TooltipTriggerPrimitive,
  TooltipArrow as TooltipArrowPrimitive,
  TooltipContent as TooltipContentPrimitive,
} from "@ui-sdk/react/tooltip"

export const TOOLTIP_DELAY = 500
const TooltipDelay = React.createContext(TOOLTIP_DELAY)

function TooltipProvider({
  children,
  delayDuration = TOOLTIP_DELAY,
}: {
  children?: React.ReactNode
  delayDuration?: number
}) {
  return (
    <TooltipDelay.Provider value={delayDuration}>
      {children}
    </TooltipDelay.Provider>
  )
}

function Tooltip({
  delay,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive>) {
  const inheritedDelay = React.useContext(TooltipDelay)
  return <TooltipPrimitive delay={delay ?? inheritedDelay} {...props} />
}

function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipTriggerPrimitive>) {
  return <TooltipTriggerPrimitive data-slot="tooltip-trigger" {...props} />
}

function TooltipContent({
  className,
  sideOffset = 8,
  collisionPadding = 12,
  children,
  ...props
}: Omit<React.ComponentProps<typeof TooltipContentPrimitive>, "children"> & {
  children?: React.ReactNode
}) {
  return (
    <TooltipContentPrimitive
      data-slot="tooltip-content"
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      className={cn(
        "z-50 inline-flex w-fit max-w-[min(320px,calc(100vw-24px))] origin-(--transform-origin) items-center gap-1.5 rounded-lg bg-foreground px-3 py-1.5 text-[13px] leading-5 [overflow-wrap:anywhere] whitespace-pre-line text-background has-data-[slot=kbd]:pr-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
        className
      )}
      {...props}
    >
      {children}
      <TooltipArrowPrimitive className="z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground" />
    </TooltipContentPrimitive>
  )
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
