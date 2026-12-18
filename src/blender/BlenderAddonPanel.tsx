import {
  ActionButton,
  ControlSection,
  ReadoutRow,
  SegmentedControl,
  SelectControl,
  SliderControl,
  TextControl,
  ToggleControl,
} from '../ui/kit';
import type { BlenderAddonPanelSchema, BlenderUiControlNode } from './types';

export interface BlenderAddonPanelProps {
  panel: BlenderAddonPanelSchema;
  onPropertyChange: (path: string, prop: string, value: string | number | boolean) => void;
  onInvokeOperator: (operatorId: string, args?: Record<string, unknown>) => void;
}

function renderNode(
  node: BlenderUiControlNode,
  onPropertyChange: BlenderAddonPanelProps['onPropertyChange'],
  onInvokeOperator: BlenderAddonPanelProps['onInvokeOperator'],
) {
  if (node.kind === 'section') {
    return (
      <ControlSection key={node.id} title={node.label} badge={node.badge} defaultOpen>
        {(node.children ?? []).map((child) => renderNode(child, onPropertyChange, onInvokeOperator))}
      </ControlSection>
    );
  }

  if (node.kind === 'slider' && node.path && node.prop) {
    return (
      <SliderControl
        key={node.id}
        label={node.label}
        value={typeof node.value === 'number' ? node.value : 0}
        min={node.min ?? 0}
        max={node.max ?? 1}
        step={node.step ?? 0.01}
        disabled={node.disabled}
        onChange={(next) => onPropertyChange(node.path!, node.prop!, next)}
      />
    );
  }

  if (node.kind === 'toggle' && node.path && node.prop) {
    return (
      <ToggleControl
        key={node.id}
        label={node.label}
        checked={Boolean(node.value)}
        disabled={node.disabled}
        onChange={(next) => onPropertyChange(node.path!, node.prop!, next)}
      />
    );
  }

  if (node.kind === 'select' && node.path && node.prop) {
    return (
      <SelectControl
        key={node.id}
        label={node.label}
        value={String(node.value ?? '')}
        options={node.options ?? []}
        disabled={node.disabled}
        onChange={(next) => onPropertyChange(node.path!, node.prop!, next)}
      />
    );
  }

  if (node.kind === 'segmented' && node.path && node.prop) {
    return (
      <SegmentedControl
        key={node.id}
        value={String(node.value ?? '')}
        options={(node.options ?? []).map((opt) => ({ id: opt.value, label: opt.label }))}
        onChange={(next) => onPropertyChange(node.path!, node.prop!, next)}
      />
    );
  }

  if (node.kind === 'text' && node.path && node.prop) {
    return (
      <TextControl
        key={node.id}
        label={node.label}
        value={String(node.value ?? '')}
        onChange={(next) => onPropertyChange(node.path!, node.prop!, next)}
      />
    );
  }

  if (node.kind === 'button' && node.operatorId) {
    return (
      <ActionButton
        key={node.id}
        label={node.label}
        disabled={node.disabled}
        fullWidth
        onClick={() => onInvokeOperator(node.operatorId!, node.operatorArgs)}
      />
    );
  }

  return <ReadoutRow key={node.id} label={node.label} value={String(node.value ?? '')} />;
}

export function BlenderAddonPanel({
  panel,
  onPropertyChange,
  onInvokeOperator,
}: BlenderAddonPanelProps) {
  return (
    <ControlSection title={panel.title} badge={panel.module} defaultOpen>
      {panel.nodes.map((node) => renderNode(node, onPropertyChange, onInvokeOperator))}
    </ControlSection>
  );
}
