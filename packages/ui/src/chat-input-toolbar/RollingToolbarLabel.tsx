import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { cn } from "@/components/lib/utils.js";

const LABEL_ROLL_TRANSITION = {
  duration: 0.2,
  ease: [0.4, 0, 0.2, 1],
} as const;

function usePrefersReducedMotion() {
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }

    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => {
      setPrefersReducedMotion(query.matches);
    };
    update();

    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", update);
      return () => {
        query.removeEventListener("change", update);
      };
    }

    query.addListener(update);
    return () => {
      query.removeListener(update);
    };
  }, []);

  return prefersReducedMotion;
}

export function RollingToolbarLabel({
  label,
  className,
  title = label,
}: {
  label: string;
  className?: string;
  title?: string;
}) {
  const reducedMotion = usePrefersReducedMotion();

  return (
    <span
      className={cn(
        "relative inline-flex h-[1.3em] min-w-0 items-center overflow-hidden leading-[1.25]",
        className,
      )}
      title={title}
    >
      {/* 减少动画时也保留相同的文字行和截断布局。 */}
      {reducedMotion ? (
        <span className="inline-flex min-w-0 whitespace-nowrap leading-[1.25]">{label}</span>
      ) : (
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            key={label}
            className="inline-flex min-w-0 whitespace-nowrap leading-[1.25]"
            initial={{ y: "0.75em", opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: "-0.75em", opacity: 0 }}
            transition={LABEL_ROLL_TRANSITION}
          >
            {label}
          </motion.span>
        </AnimatePresence>
      )}
    </span>
  );
}
