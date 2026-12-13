"use client";

import { useEffect, useState } from "react";
import { LockKeyhole } from "lucide-react";
import { safetyNumber, verifyContact } from "@/lib/crypto/e2ee";
import type { User } from "@/types";
import { Modal } from "./Modal";

export function SafetyNumberModal({
  user,
  peer,
  onClose,
}: {
  user: User;
  peer: User;
  onClose: () => void;
}) {
  const [value, setValue] =
    useState<Awaited<ReturnType<typeof safetyNumber>>>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void safetyNumber(user.id, peer.id)
      .then((result) => {
        if (live) setValue(result);
      })
      .catch((failure: Error) => {
        if (live) setError(failure.message);
      });
    return () => {
      live = false;
    };
  }, [user.id, peer.id]);

  return (
    <Modal title="Safety number" onClose={onClose}>
      <div className="space-y-4 text-center">
        <LockKeyhole className="mx-auto text-[#2C6BED]" />
        <p className="text-sm">
          Compare this number with {peer.display_name} in person or through a
          trusted channel.
        </p>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        {!value && !error && (
          <p className="text-sm">Loading encryption keys…</p>
        )}
        {value && (
          <>
            <svg
              className="mx-auto size-32 bg-white p-2 text-[#101820]"
              viewBox="0 0 16 16"
              aria-label="Safety number fingerprint grid"
            >
              {Array.from(value.fingerprint, (digit, index) =>
                Array.from({ length: 4 }, (_, bit) =>
                  Number.parseInt(digit, 16) & (8 >> bit) ? (
                    <rect
                      key={index * 4 + bit}
                      x={(index * 4 + bit) % 16}
                      y={Math.floor((index * 4 + bit) / 16)}
                      width="1"
                      height="1"
                      fill="currentColor"
                    />
                  ) : null,
                ),
              )}
            </svg>
            <div className="mx-auto grid max-w-[280px] grid-cols-4 gap-2 font-mono text-base tabular-nums">
              {value.digits.match(/.{5}/g)?.map((block, i) => (
                <span key={i}>{block}</span>
              ))}
            </div>
            <label className="flex items-center justify-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={value.pin.verified}
                onChange={async (event) => {
                  try {
                    const next = await verifyContact(
                      user.id,
                      peer.id,
                      value.pin,
                      event.target.checked,
                    );
                    setValue({ ...value, pin: next });
                    window.dispatchEvent(
                      new CustomEvent("signal-key-change", {
                        detail: { user_id: peer.id, verified: !next.changed },
                      }),
                    );
                  } catch (failure) {
                    setError((failure as Error).message);
                  }
                }}
              />
              Mark as verified
            </label>
          </>
        )}
      </div>
    </Modal>
  );
}
