export default function Placeholder({ icon, title, children }) {
  return (
    <div className="placeholder">
      <h1>
        {icon} {title}
      </h1>
      <p className="muted">Coming soon — the table is being built.</p>
      {children}
    </div>
  );
}
