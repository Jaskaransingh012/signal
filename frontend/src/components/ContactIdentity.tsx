import type { User } from "@/types";
import { Avatar } from "./Avatar";

export function formatContactPhone(value?: string | null) {
  if (!value) return "";
  if (/^\+1\d{10}$/.test(value))
    return value.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "+1 ($1) $2-$3");
  if (/^\+1\d{7}$/.test(value))
    return value.replace(/^\+1(\d{3})(\d{4})$/, "+1 $1-$2");
  return value;
}

export function ContactIdentity({
  user,
  size = 36,
}: {
  user: User;
  size?: number;
}) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2.5">
      <Avatar user={user} size={size} />
      <span className="min-w-0 text-left">
        <span className="block truncate text-sm font-semibold">
          {user.display_name}
        </span>
        <span className="block truncate text-xs text-[#666]">
          {user.demo_phone_number
            ? formatContactPhone(user.demo_phone_number)
            : `@${user.username}${user.phone_number ? ` · ${formatContactPhone(user.phone_number)}` : ""}`}
        </span>
      </span>
    </span>
  );
}
