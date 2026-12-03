import { colorScheme, createMotion, Image, token, View } from "nsh";
import orbitHexSvg from "../assets/hero/orbit-hex.svg";
import orbitRingSvg from "../assets/hero/orbit-ring.svg";
import radarRingSvg from "../assets/hero/radar-ring.svg";
import sparkClusterSvg from "../assets/hero/spark-cluster.svg";
import { Icon } from "./icon";

function reactiveToken(name: "primary" | "muted-foreground" | "border-strong"): string {
  colorScheme();
  return token(name);
}

/**
 * Layered animated SVG hero emblem for the Forge NSH main landing state.
 * Combines a slowly orbiting dashed ring, a breathing hex frame, floating
 * sparkles, and a crisp central badge on the UI thread via createMotion.
 */
export function ForgeHeroEmblem() {
  const orbitSpin = createMotion({ enter: "spin", duration: 28000 });
  const hexBreathe = createMotion({ enter: "breathe", duration: 3600 });
  const sparkFloat = createMotion({ enter: "float", duration: 4200 });
  const coreEnter = createMotion({ enter: "popIn", duration: 320 });

  return (
    <View class="relative items-center justify-center" style={{ width: 92, height: 92 }}>
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-50" style={orbitSpin.style}>
        <Image
          src={orbitRingSvg}
          style={{ width: 92, height: 92, tintColor: reactiveToken("primary") }}
        />
      </View>
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-45" style={hexBreathe.style}>
        <Image
          src={orbitHexSvg}
          style={{ width: 84, height: 84, tintColor: reactiveToken("muted-foreground") }}
        />
      </View>
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-75" style={sparkFloat.style}>
        <Image
          src={sparkClusterSvg}
          style={{ width: 92, height: 92, tintColor: reactiveToken("primary") }}
        />
      </View>
      <View
        class="size-12 items-center justify-center rounded-(--radius-2xl) border border-primary/35 bg-primary-soft"
        style={coreEnter.style}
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
  const orbitSpin = createMotion({ enter: "spin", duration: 20000 });
  const auraBreathe = createMotion({ enter: "breathe", duration: 2800 });
  const sparkFloat = createMotion({ enter: "float", duration: 3400 });
  const coreEnter = createMotion({ enter: "popIn", duration: 280 });

  return (
    <View class="relative items-center justify-center" style={{ width: box(), height: box() }}>
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-60" style={orbitSpin.style}>
        <Image
          src={orbitRingSvg}
          style={{ width: box(), height: box(), tintColor: reactiveToken("primary") }}
        />
      </View>
      <If when={!isSmall()}>
        <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-80" style={sparkFloat.style}>
          <Image
            src={sparkClusterSvg}
            style={{ width: 92, height: 92, tintColor: reactiveToken("primary") }}
          />
        </View>
      </If>
      <View
        class={`pointer-events-none absolute rounded-full border border-primary/25 bg-primary-soft/50 ${isSmall() ? "size-9" : "size-16"}`}
        style={auraBreathe.style}
      />
      <View
        class={`items-center justify-center border border-primary/40 bg-primary ${
          isSmall() ? "size-7 rounded-(--radius-lg)" : "size-12 rounded-(--radius-2xl)"
        }`}
        style={coreEnter.style}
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
  const hexBreathe = createMotion({ enter: "breathe", duration: 4000 });
  const sparkFloat = createMotion({ enter: "float", duration: 4600 });
  const coreEnter = createMotion({ enter: "popIn", duration: 260 });

  return (
    <View class="relative items-center justify-center" style={{ width: 80, height: 80 }}>
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-40" style={hexBreathe.style}>
        <Image
          src={orbitHexSvg}
          style={{ width: 78, height: 78, tintColor: reactiveToken("muted-foreground") }}
        />
      </View>
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-65" style={sparkFloat.style}>
        <Image
          src={sparkClusterSvg}
          style={{ width: 80, height: 80, tintColor: reactiveToken("primary") }}
        />
      </View>
      <View
        class="size-11 items-center justify-center rounded-(--radius-2xl) border border-border bg-surface-soft"
        style={coreEnter.style}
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
  const radarSpin = createMotion({ enter: "spin", duration: 18000 });
  const auraBreathe = createMotion({ enter: "breathe", duration: 3000 });
  const coreEnter = createMotion({ enter: "popIn", duration: 300 });

  return (
    <View class="relative items-center justify-center" style={{ width: 84, height: 84 }}>
      <View class="pointer-events-none absolute inset-0 items-center justify-center opacity-65" style={radarSpin.style}>
        <Image
          src={radarRingSvg}
          style={{ width: 84, height: 84, tintColor: reactiveToken("primary") }}
        />
      </View>
      <View
        class="pointer-events-none absolute size-14 rounded-full border border-primary/25 bg-primary-soft/60"
        style={auraBreathe.style}
      />
      <View
        class="size-11 items-center justify-center rounded-(--radius-2xl) border border-primary/40 bg-primary-soft"
        style={coreEnter.style}
      >
        <Icon name="shield" size="lg" tone="accent" />
      </View>
    </View>
  );
}
