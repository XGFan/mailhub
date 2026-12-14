import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from 'next-themes';
import { Button } from '@/components/ui/button';

const THEMES = {
  system: { next: 'light', label: 'Theme: System', Icon: Monitor },
  light: { next: 'dark', label: 'Theme: Light', Icon: Sun },
  dark: { next: 'system', label: 'Theme: Dark', Icon: Moon },
} as const;

/**
 * Cycle System → Light → Dark (persisted by next-themes). The icon shows the
 * current choice. Reads `theme`, not `resolvedTheme`: the latter never says
 * "system", so there would be no way back to following the OS.
 */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const { next, label, Icon } = THEMES[theme as keyof typeof THEMES] ?? THEMES.system;
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      onClick={() => setTheme(next)}
    >
      <Icon className="size-4" />
    </Button>
  );
}
