export function IssueBadges({
  active,
  resolved,
}: {
  active: number;
  resolved: number;
}) {
  if (active === 0 && resolved === 0) return null;
  return (
    <span className="ps-issue-badges">
      {active > 0 && (
        <span
          className="ps-issue-badge ps-issue-badge-active"
          title={`${active} open finding${active === 1 ? "" : "s"}`}
        >
          ⚠ {active}
        </span>
      )}
      {resolved > 0 && (
        <span
          className="ps-issue-badge ps-issue-badge-resolved"
          title={`${resolved} resolved finding${resolved === 1 ? "" : "s"}`}
        >
          ✓ {resolved}
        </span>
      )}
    </span>
  );
}
