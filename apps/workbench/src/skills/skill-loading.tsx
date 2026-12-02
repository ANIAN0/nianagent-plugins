type Shape = "list" | "timeline" | "directory" | "projects" | "document"

export function SkillLoading({
  label,
  shape = "list",
}: {
  label: string
  shape?: Shape
}) {
  const count = shape === "directory" ? 1 : 3
  return (
    <div role="status" className="sw-loading" data-shape={shape}>
      <span className={shape === "document" ? "sw-loading-label" : "sr-only"}>
        {label}
      </span>
      {shape === "timeline" && (
        <div aria-hidden="true" className="sw-loading-date" />
      )}
      <div aria-hidden="true" className="sw-loading-rows">
        {Array.from({ length: count }, (_, index) => (
          <div className="sw-loading-row" key={index}>
            <span className="sw-loading-mark" />
            <div className="sw-loading-copy">
              <span />
              <span />
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
