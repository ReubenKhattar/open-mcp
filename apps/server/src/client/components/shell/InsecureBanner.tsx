import { strings } from "../../strings";

export function InsecureBanner({
  phone,
  onSetPassword,
}: {
  phone: boolean;
  onSetPassword: () => void;
}) {
  return (
    <div className={`insecure-admin-banner ${phone ? "compact" : ""}`} role="alert">
      <span>{strings.insecureBanner}</span>
      <button type="button" className="secondary sm" onClick={onSetPassword}>
        {phone ? strings.setAdminPassword : strings.howToSetPassword}
      </button>
    </div>
  );
}
