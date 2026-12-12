import type { User } from "@/types";
export function Avatar({
  user,
  size = 40,
  online = false,
}: {
  user: Pick<
    User,
    "display_name" | "avatar_initials" | "avatar_color" | "is_online"
  >;
  size?: number;
  online?: boolean;
}) {
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <div
        className="grid h-full w-full place-items-center rounded-full text-sm font-semibold text-white"
        style={{ background: user.avatar_color }}
      >
        {user.avatar_initials || user.display_name.slice(0, 2).toUpperCase()}
      </div>
      {online && user.is_online && (
        <span className="absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white bg-[#48B983]" />
      )}
    </div>
  );
}
