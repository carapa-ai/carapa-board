import type { ComponentType, ReactNode } from 'react';
import { getPluginUis, type PluginSlotProps } from '@/lib/plugin-ui';
import type { AppConfig } from '@/components/layout/project-settings/shared';

/**
 * Renders the components that enabled plugins contribute to slot `name`. With
 * no contribution (or `config` not loaded yet) it renders `children`; with
 * contributions it renders them instead, each receiving `children` as
 * `fallback`.
 */
export function PluginSlot<K extends keyof PluginSlotProps>({
  name,
  config,
  props,
  children,
}: {
  name: K;
  config: AppConfig | undefined;
  props: PluginSlotProps[K];
  children?: ReactNode;
}) {
  if (!config) return <>{children}</>;
  const contributions = getPluginUis().flatMap((plugin) => {
    const Component = plugin.slots?.[name] as
      | ComponentType<Record<string, unknown>>
      | undefined;
    if (!Component || (plugin.isEnabled && !plugin.isEnabled(config)))
      return [];
    return [{ plugin: plugin.name, Component }];
  });
  if (contributions.length === 0) return <>{children}</>;
  return (
    <>
      {contributions.map(({ plugin, Component }) => (
        <div
          key={plugin}
          data-ui={`plugin-slot-${plugin}`}
          className="contents"
        >
          <Component {...props} fallback={children} />
        </div>
      ))}
    </>
  );
}
