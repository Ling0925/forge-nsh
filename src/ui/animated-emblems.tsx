import { createMotion, effect, Image, signal, View } from "nsh";
import orbitHexSvg from "../assets/hero/orbit-hex.svg";
import orbitRingSvg from "../assets/hero/orbit-ring.svg";
import radarRingSvg from "../assets/hero/radar-ring.svg";
import sparkClusterSvg from "../assets/hero/spark-cluster.svg";
import { reactiveToken } from "../theme";
import {
  applyDecorativeHidden,
  createDecorativeHostId,
  EMBLEM_MOTION_LIMIT_MS,
  observeReducedMotion,
  prefersReducedMotion,
} from "./a11y-primitives";
import { Icon } from "./icon";

type EmblemMotionConfig = Parameters<typeof createMotion>[0];
type EmblemMotionHandle = ReturnType<typeof createMotion>;

/**
 * Shared hero emblem motion controller (WCAG 2.2 SC 2.2.2 / G11 / G152 / C39):
 * - Immediately disables all motion when `prefers-reduced-motion: reduce` matches.
 * - Limits automatic ambient loops (spin/breathe/float) to `EMBLEM_MOTION_LIMIT_MS` (< 5s).
 */
function useEmblemMotion(name: string) {
  const hostId = createDecorativeHostId(`emblem-${name}`);
  const initialReduced = prefersReducedMotion();
  const reducedMotion = signal(initialReduced);
  const ambientActive = signal(!initialReduced);

  effect(() => {
    const syncTimer = setTimeout(() => applyDecorativeHidden(hostId, true), 0);
    const stopObserve = observeReducedMotion((reduced) => {
      if (reduced) {
        reducedMotion.set(true);
        ambientActive.set(false);
      }
    });
    let limitTimer: ReturnType<typeof setTimeout> | undefined;
    if (!initialReduced) {
      limitTimer = setTimeout(() => {
        ambientActive.set(false);
      }, EMBLEM_MOTION_LIMIT_MS);
    }
    return () => {
      clearTimeout(syncTimer);
      stopObserve();
      if (limitTimer !== undefined) clearTimeout(limitTimer);
    };
  });

  const makeMotion = (config: EmblemMotionConfig): EmblemMotionHandle | undefined => {
    if (initialReduced) return undefined;
    return createMotion(config);
  };

  return {
    hostId,
    onLayout: () => applyDecorativeHidden(hostId, true),
    ambientStyle: (motion: EmblemMotionHandle | undefined) => (ambientActive() ? motion?.style : undefined),
    enterStyle: (motion: EmblemMotionHandle | undefined) => (reducedMotion() ? undefined : motion?.style),
    makeMotion,
  };
}

/**
 * Layered animated SVG hero emblem for the Forge NSH main landing state.
 * Combines a slowly orbiting dashed ring, a breathing hex frame, floating
 * sparkles, and a crisp central badge on the UI thread via createMotion.
 */
export function ForgeHeroEmblem() {
  const ctrl = useEmblemMotion("forge");
  const orbitSpin = ctrl.makeMotion({ enter: "spin", duration: 28000 });
  const hexBreathe = ctrl.makeMotion({ enter: "breathe", duration: 3600 });
  const sparkFloat = ctrl.makeMotion({ enter: "float", duration: 4200 });
  const coreEnter = ctrl.makeMotion({ enter: "popIn", duration: 320 });

  return (
    <View
      testID={ctrl.hostId}
      accessibilityLabel=""
      onLayout={ctrl.onLayout}
      class="relative items-center justify-center"
      style={{ width: 92, height: 92 }}
    >
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-50" style={ctrl.ambientStyle(orbitSpin)}>
        <Image
          accessibilityLabel=""
          src={orbitRingSvg}
          style={{ width: 92, height: 92, tintColor: reactiveToken("primary") }}
        />
      </View>
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-45" style={ctrl.ambientStyle(hexBreathe)}>
        <Image
          accessibilityLabel=""
          src={orbitHexSvg}
          style={{ width: 84, height: 84, tintColor: reactiveToken("muted-foreground") }}
        />
      </View>
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-75" style={ctrl.ambientStyle(sparkFloat)}>
        <Image
          accessibilityLabel=""
          src={sparkClusterSvg}
          style={{ width: 92, height: 92, tintColor: reactiveToken("primary") }}
        />
      </View>
      <View
        class="size-12 items-center justify-center rounded-(--radius-2xl) border border-primary/35 bg-primary-soft"
        style={ctrl.enterStyle(coreEnter)}
      >
        <Icon name="sparkles" size="xl" tone="accent" />
      </View>
    </View>
  );
}

/**
 * Layered animated SVG emblem for the Bot Main Dispatcher landing & loading states.
 */
export function BotHeroEmblem(props: { size?: "sm" | "md" }) {
  const isSmall = () => props.size === "sm";
  const box = () => (isSmall() ? 52 : 92);
  const ctrl = useEmblemMotion("bot");
  const orbitSpin = ctrl.makeMotion({ enter: "spin", duration: 20000 });
  const auraBreathe = ctrl.makeMotion({ enter: "breathe", duration: 2800 });
  const sparkFloat = ctrl.makeMotion({ enter: "float", duration: 3400 });
  const coreEnter = ctrl.makeMotion({ enter: "popIn", duration: 280 });

  return (
    <View
      testID={ctrl.hostId}
      accessibilityLabel=""
      onLayout={ctrl.onLayout}
      class="relative items-center justify-center"
      style={{ width: box(), height: box() }}
    >
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-60" style={ctrl.ambientStyle(orbitSpin)}>
        <Image
          accessibilityLabel=""
          src={orbitRingSvg}
          style={{ width: box(), height: box(), tintColor: reactiveToken("primary") }}
        />
      </View>
      <If when={!isSmall()}>
        <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-80" style={ctrl.ambientStyle(sparkFloat)}>
          <Image
            accessibilityLabel=""
            src={sparkClusterSvg}
            style={{ width: 92, height: 92, tintColor: reactiveToken("primary") }}
          />
        </View>
      </If>
      <View
        class={`pointer-events-none absolute rounded-full border border-primary/25 bg-primary-soft/50 ${isSmall() ? "size-9" : "size-16"}`}
        style={ctrl.ambientStyle(auraBreathe)}
      />
      <View
        class={`items-center justify-center border border-primary/40 bg-primary ${
          isSmall() ? "size-7 rounded-(--radius-lg)" : "size-12 rounded-(--radius-2xl)"
        }`}
        style={ctrl.enterStyle(coreEnter)}
      >
        <Icon name="bot" size={isSmall() ? "sm" : "xl"} tone="inverse" />
      </View>
    </View>
  );
}

/**
 * Subtle animated SVG emblem for an empty regular conversation thread.
 */
export function ThreadHeroEmblem() {
  const ctrl = useEmblemMotion("thread");
  const hexBreathe = ctrl.makeMotion({ enter: "breathe", duration: 4000 });
  const sparkFloat = ctrl.makeMotion({ enter: "float", duration: 4600 });
  const coreEnter = ctrl.makeMotion({ enter: "popIn", duration: 260 });

  return (
    <View
      testID={ctrl.hostId}
      accessibilityLabel=""
      onLayout={ctrl.onLayout}
      class="relative items-center justify-center"
      style={{ width: 80, height: 80 }}
    >
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-40" style={ctrl.ambientStyle(hexBreathe)}>
        <Image
          accessibilityLabel=""
          src={orbitHexSvg}
          style={{ width: 78, height: 78, tintColor: reactiveToken("muted-foreground") }}
        />
      </View>
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-65" style={ctrl.ambientStyle(sparkFloat)}>
        <Image
          accessibilityLabel=""
          src={sparkClusterSvg}
          style={{ width: 80, height: 80, tintColor: reactiveToken("primary") }}
        />
      </View>
      <View
        class="size-11 items-center justify-center rounded-(--radius-2xl) border border-border bg-surface-soft"
        style={ctrl.enterStyle(coreEnter)}
      >
        <Icon name="compass" size="lg" tone="accent" />
      </View>
    </View>
  );
}

/**
 * Animated security radar SVG emblem for the device pairing screen.
 */
export function PairingHeroEmblem() {
  const ctrl = useEmblemMotion("pairing");
  const radarSpin = ctrl.makeMotion({ enter: "spin", duration: 18000 });
  const auraBreathe = ctrl.makeMotion({ enter: "breathe", duration: 3000 });
  const coreEnter = ctrl.makeMotion({ enter: "popIn", duration: 300 });

  return (
    <View
      testID={ctrl.hostId}
      accessibilityLabel=""
      onLayout={ctrl.onLayout}
      class="relative items-center justify-center"
      style={{ width: 84, height: 84 }}
    >
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-65" style={ctrl.ambientStyle(radarSpin)}>
        <Image
          accessibilityLabel=""
          src={radarRingSvg}
          style={{ width: 84, height: 84, tintColor: reactiveToken("primary") }}
        />
      </View>
      <View
        class="pointer-events-none absolute size-14 rounded-full border border-primary/25 bg-primary-soft/60"
        style={ctrl.ambientStyle(auraBreathe)}
      />
      <View
        class="size-11 items-center justify-center rounded-(--radius-2xl) border border-primary/40 bg-primary-soft"
        style={ctrl.enterStyle(coreEnter)}
      >
        <Icon name="shield" size="lg" tone="accent" />
      </View>
    </View>
  );
}
