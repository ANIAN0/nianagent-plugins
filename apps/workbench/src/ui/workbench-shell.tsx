"use client"

import Link from "next/link"
import { useEffect, useState, type ReactNode } from "react"
import {
  Check,
  Copy,
  Home,
  Moon as MoonIcon,
  Sun,
  type LucideIcon,
} from "lucide-react"
import { Button } from "@/ui/button"
import { cn } from "cn"

const THEME_KEY = "moon-notes-theme"

export type WorkbenchNavGroup = {
  label: string
  items: {
    id: string
    title: string
    icon: LucideIcon
    badge?: string | number
  }[]
}

export function useWorkbenchTheme() {
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    if (typeof window === "undefined") return "light"
    try {
      return localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light"
    } catch {
      return "light"
    }
  })

  useEffect(() => {
    try {
      const dark = localStorage.getItem(THEME_KEY) === "dark"
      document.documentElement.classList.toggle("dark", dark)
      document.documentElement.classList.toggle("light", !dark)
    } catch {
      /* ignore storage errors */
    }
  }, [])

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark"
    setTheme(next)
    document.documentElement.classList.remove("light", "dark")
    document.documentElement.classList.add(next)
    try {
      localStorage.setItem(THEME_KEY, next)
    } catch {
      /* ignore storage errors */
    }
  }

  return { theme, toggleTheme }
}

export function WorkbenchShell({
  title,
  headerAction,
  navGroups,
  activeNavId,
  onSelectNav,
  navDisabled,
  sidebarBody,
  topbarLeft,
  topbarActions,
  compactHeader = false,
  mastWidth,
  homeHref = "/",
  children,
}: {
  title: string
  headerAction?: ReactNode
  navGroups?: WorkbenchNavGroup[]
  activeNavId?: string
  onSelectNav?: (id: string) => void
  navDisabled?: boolean
  sidebarBody?: ReactNode
  topbarLeft?: ReactNode
  topbarActions?: ReactNode
  compactHeader?: boolean
  mastWidth?: string
  homeHref?: string
  children: ReactNode
}) {
  const { theme, toggleTheme } = useWorkbenchTheme()
  const themeButton = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={theme === "dark" ? "切换到浅色模式" : "切换到深色模式"}
      title={theme === "dark" ? "切换到浅色模式" : "切换到深色模式"}
      onClick={toggleTheme}
    >
      {theme === "dark" ? (
        <Sun className="size-4" />
      ) : (
        <MoonIcon className="size-4" />
      )}
    </Button>
  )

  return (
    <div
      className={cn("wb-shell", compactHeader && "wb-shell-compact")}
      style={
        mastWidth
          ? ({ "--wb-mast-width": mastWidth } as React.CSSProperties)
          : undefined
      }
    >
      <aside className="wb-mast">
        <div className="wb-mast-inner">
          <div className="mb-2 flex h-12 shrink-0 items-center justify-between gap-2 px-2.5 max-md:mb-0 max-md:h-auto max-md:px-4 max-md:py-2.5">
            <span className="truncate text-sm font-semibold tracking-[-0.015em] text-sidebar-foreground">
              {title}
            </span>
            {headerAction}
          </div>

          {navGroups && onSelectNav ? (
            <nav
              className="flex flex-1 flex-col gap-5 max-md:flex-row max-md:gap-2 max-md:overflow-x-auto max-md:border-t max-md:border-sidebar-border max-md:px-3 max-md:py-2"
              aria-label="工作台导航"
            >
              {navGroups.map(({ label, items }) => (
                <div
                  key={label}
                  className="flex flex-col gap-1 max-md:flex-none max-md:flex-row max-md:items-center"
                  role="group"
                  aria-label={label}
                >
                  <span className="px-2.5 pb-1 text-xs font-medium text-muted-foreground/75 max-md:hidden">
                    {label}
                  </span>
                  {items.map(({ id, title: itemTitle, icon: Icon, badge }) => {
                    const active = activeNavId === id
                    return (
                      <button
                        key={id}
                        type="button"
                        disabled={navDisabled}
                        aria-current={active ? "page" : undefined}
                        onClick={() => onSelectNav(id)}
                        className={cn(
                          "flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring disabled:opacity-50 max-md:w-auto max-md:shrink-0 max-md:px-3",
                          active
                            ? "bg-card font-medium text-foreground shadow-[0_1px_2px_rgb(15_23_42/0.04)] ring-1 ring-border/80"
                            : "font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                        )}
                      >
                        <Icon
                          aria-hidden="true"
                          className={cn(
                            "size-4 shrink-0",
                            active ? "text-primary" : "text-muted-foreground/80"
                          )}
                        />
                        <span className="flex-1 truncate">{itemTitle}</span>
                        {badge !== undefined && badge !== "" && (
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {badge}
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              ))}
            </nav>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col max-md:hidden">
              {sidebarBody}
            </div>
          )}

          <div className="mt-4 flex items-center justify-between border-t border-border/60 pt-3 max-md:hidden">
            <Link
              href={homeHref}
              prefetch={false}
              className="flex h-8 items-center gap-2 rounded-lg px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
            >
              <Home className="size-3.5" />
              返回 Moon 主页
            </Link>
            {compactHeader && themeButton}
          </div>
        </div>
      </aside>

      <header
        className={
          compactHeader
            ? "wb-topbar max-md:flex-wrap max-md:gap-y-1"
            : "wb-topbar"
        }
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {topbarLeft}
          {compactHeader && (
            <div className="ml-auto flex md:hidden">{themeButton}</div>
          )}
        </div>
        <div
          className={
            compactHeader
              ? "flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1 empty:hidden max-md:has-[>:nth-child(2)]:w-full"
              : "flex shrink-0 items-center gap-2"
          }
        >
          {topbarActions}
          {!compactHeader && themeButton}
        </div>
      </header>

      <div className="wb-sheet-wrap">
        <div className="wb-sheet">{children}</div>
      </div>
    </div>
  )
}

export function WorkbenchSegmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
}: {
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
  ariaLabel: string
  className?: string
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex h-8 shrink-0 items-center gap-0.5 rounded-lg bg-muted p-[3px]",
        className
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              "inline-flex h-[26px] items-center justify-center rounded-md px-2.5 text-xs font-medium whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active
                ? "bg-card text-foreground shadow-[0_1px_2px_rgb(15_23_42/0.06)]"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

export function WorkbenchStatusDot({
  tone = "neutral",
  label,
  className,
}: {
  tone?: "neutral" | "info" | "warning" | "success" | "danger"
  label: string
  className?: string
}) {
  const dotClass = {
    neutral: "bg-muted-foreground/60",
    info: "bg-primary",
    warning: "bg-status-warning",
    success: "bg-status-success",
    danger: "bg-destructive",
  }[tone]

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 text-xs font-medium text-muted-foreground",
        className
      )}
    >
      <span
        aria-hidden="true"
        className={cn("size-1.5 rounded-full", dotClass)}
      />
      <span>{label}</span>
    </span>
  )
}

export function WorkbenchCopyButton({
  value,
  label = "复制",
  className,
}: {
  value: string
  label?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      title={copied ? "已复制" : label}
      aria-label={copied ? "已复制" : label}
      className={className}
      onClick={(e) => {
        e.stopPropagation()
        void navigator.clipboard?.writeText(value).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        })
      }}
    >
      {copied ? (
        <Check className="size-3 text-status-success" />
      ) : (
        <Copy className="size-3" />
      )}
    </Button>
  )
}

export function WorkbenchLoading({
  label,
  rows = 4,
}: {
  label: string
  rows?: number
}) {
  return (
    <div role="status" className="wb-loading">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div className="wb-loading-row" key={index} aria-hidden="true">
          <span className="wb-loading-mark" />
          <div className="wb-loading-copy">
            <span />
            <span />
          </div>
        </div>
      ))}
    </div>
  )
}

export function WorkbenchEmptyState({
  title,
  description,
  action,
}: {
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="flex min-h-56 flex-col items-center justify-center gap-3 rounded-xl border border-dashed bg-card/50 p-8 text-center">
      <p className="text-sm font-medium text-foreground">{title}</p>
      {description && (
        <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
          {description}
        </p>
      )}
      {action && <div className="mt-1">{action}</div>}
    </div>
  )
}
