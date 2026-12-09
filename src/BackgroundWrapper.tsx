import { ReactNode, useState, useEffect, useMemo, useRef } from "react";
import "./App.css";
import images from "./images.json";
import Snowfall from "./components/Snowfall";
import { imageLayerOpacity } from "./backgroundOpacity";
import {
  BACKGROUND_HASH_PARAM,
  BACKGROUND_STORAGE_KEY,
  resolveBackgroundIndex,
  stepBackgroundIndex,
} from "./backgroundSelection";

interface BackgroundWrapperProps {
  children: ReactNode;
}

const GRAIN_FILTER = `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'><filter id='noiseFilter'><feTurbulence type='fractalNoise' baseFrequency='0.49' numOctaves='5' result='noise'/><feComponentTransfer in='noise' result='sharpNoise'><feFuncR type='linear' slope='3' intercept='-1'/><feFuncG type='linear' slope='3' intercept='-1'/><feFuncB type='linear' slope='3' intercept='-1'/></feComponentTransfer><feColorMatrix type='matrix' values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.25 0'/></filter></svg>#noiseFilter")`;

/** Reads the pinned background from localStorage; unavailable storage means random. */
function readStoredBackground(): string | null {
  try {
    return window.localStorage.getItem(BACKGROUND_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Helper function to fetch and preload the background image as a blob
 */
async function fetchImage(url: string, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Failed to fetch image: ${response.statusText}`);
  }
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}

/**
 * Resolves the list of eligible images based on viewport size
 */
function getEligibleImages(width: number, height: number) {
  // Filter for images that are large enough to cover the viewport
  const eligible = images.filter(img => width <= img.width && height <= img.height);

  if (eligible.length > 0) {
    return eligible;
  } else {
    // Fallback: If viewport is larger than all images, use the largest image(s) by area
    const maxArea = Math.max(...images.map(img => img.width * img.height));
    return images.filter(img => img.width * img.height === maxArea);
  }
}

/**
 * Selects a random image path from the comma-separated eligible image URLs
 */
function getRandomImageFromKeys(keysStr: string): string {
  const list = keysStr.split(",");
  if (list.length === 0 || !list[0]) return "";
  const randomIndex = Math.floor(Math.random() * list.length);
  return list[randomIndex] ?? "";
}

function BackgroundWrapper({ children }: BackgroundWrapperProps) {
  const [viewport, setViewport] = useState(
    typeof window !== "undefined" ? { w: window.innerWidth, h: window.innerHeight } : { w: 1024, h: 768 }
  );

  const [activeImage, setActiveImage] = useState<string>("");
  const [activeImageUrl, setActiveImageUrl] = useState<string>("");
  const activeImageRef = useRef<string>("");
  activeImageRef.current = activeImage;
  const activeImageUrlRef = useRef<string>("");
  activeImageUrlRef.current = activeImageUrl;

  // A pinned background (devtools, `#bg=N` hash, or the `b` shortcut) replaces
  // the random pick; null keeps the original random behavior.
  const [manualIndex, setManualIndex] = useState<number | null>(() =>
    typeof window === "undefined"
      ? null
      : resolveBackgroundIndex(readStoredBackground(), window.location.hash, images)
  );

  // A hash change applies live, so devtools can switch backgrounds without a reload.
  useEffect(() => {
    const onHashChange = () => {
      setManualIndex(resolveBackgroundIndex(readStoredBackground(), window.location.hash, images));
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // `b` cycles backgrounds and persists the pick; skipped while typing in a field.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key !== "b" && event.key !== "B") return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.isContentEditable || /^(input|textarea|select)$/i.test(target.tagName))
      ) {
        return;
      }
      const current = images.findIndex((img) => img.url === activeImageUrlRef.current);
      const next = stepBackgroundIndex(current >= 0 ? current : null, images.length, event.key === "B" ? -1 : 1);
      event.preventDefault();
      setManualIndex(next);
      try {
        window.localStorage.setItem(BACKGROUND_STORAGE_KEY, String(next));
      } catch {
        // Storage unavailable: the selection still applies for this session.
      }
      window.location.hash = `${BACKGROUND_HASH_PARAM}=${next}`;
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // 1. Listen for window resize events to update current width & height
  useEffect(() => {
    const handleResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    // Call once on mount to ensure we capture the correct initial width and height
    handleResize();

    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // 2. Select, fetch, and update image when eligible image pool changes
  const eligibleImages = getEligibleImages(viewport.w, viewport.h);
  const eligibleKeys = eligibleImages.map(img => img.url).sort().join(",");

  const manualUrl = manualIndex === null ? "" : (images[manualIndex]?.url ?? "");

  useEffect(() => {
    // A pinned background bypasses both the random pick and the viewport
    // eligibility filter; random selection keeps its original behavior.
    const nextRawUrl = manualUrl || getRandomImageFromKeys(eligibleKeys);
    if (!nextRawUrl) return;

    const controller = new AbortController();
    let cancelled = false;

    fetchImage(nextRawUrl, controller.signal)
      .then((objectUrl) => {
        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
          return;
        }

        setActiveImage((prev) => {
          if (prev && prev.startsWith("blob:")) {
            URL.revokeObjectURL(prev);
          }
          return objectUrl;
        });
        setActiveImageUrl(nextRawUrl);
      })
      .catch((error) => {
        if (cancelled || controller.signal.aborted) return;
        console.error("Failed to prefetch image:", error);
        // Fallback directly to the raw URL path if fetch fails
        setActiveImage(nextRawUrl);
        setActiveImageUrl(nextRawUrl);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [eligibleKeys, manualUrl]);


  // 3. Clean up active blob URLs to prevent memory leaks when wrapper unmounts
  useEffect(() => {
    return () => {
      const img = activeImageRef.current;
      if (img && img.startsWith("blob:")) URL.revokeObjectURL(img);
    };
  }, []);

  const activeImgObj = useMemo(
    () => images.find(img => img.url === activeImageUrl),
    [activeImageUrl]
  );
  const opacity = imageLayerOpacity(activeImgObj);

  return (
    <div className="relative min-h-screen text-slate-200">
      {/* Master Background Color Layer */}
      <div className="fixed inset-0 z-0 bg-black" />

      {/* Master Background Image Layer */}
      {activeImage && (
        <div
          className="fixed inset-0 z-0 bg-cover bg-center bg-no-repeat contrast-[1.1] sepia-[0.15]"
          style={{ backgroundImage: `url('${activeImage}')`, opacity }}
        />
      )}

      {/* Master Grain Overlay Layer */}
      <div
        className="fixed inset-0 z-0 mix-blend-multiply pointer-events-none"
        style={{ filter: GRAIN_FILTER }}
      />

      {/* Seasonal snowfall: faint, behind the UI, Nov 20 - Dec 31 only */}
      <Snowfall />

      {/* Render whatever is inside the wrapper */}
      <div className="relative z-10 min-h-screen">
        {children}
      </div>
    </div>
  );
}

export default BackgroundWrapper;
