import { useEffect, useState } from "react";

export const PHONE_QUERY = "(max-width: 820px)";

export function usePhoneLayout(): boolean {
  const [phone, setPhone] = useState(() => (typeof window === "undefined" ? false : window.matchMedia(PHONE_QUERY).matches));
  useEffect(() => {
    const media = window.matchMedia(PHONE_QUERY);
    const onChange = () => setPhone(media.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return phone;
}
