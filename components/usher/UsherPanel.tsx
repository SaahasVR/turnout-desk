'use client';

// Placeholder so the layout import always builds; replaced by the full panel.
export interface UsherPanelProps {
  workspace?: 'original' | 'live';
  asOf?: string;
}

export default function UsherPanel({ workspace = 'original', asOf = '2025-04-20' }: UsherPanelProps) {
  return (
    <aside aria-label="Usher, the analyst" data-workspace={workspace} data-date={asOf}>
      <strong>Usher</strong>
      <p>Ask a question about the campaign data.</p>
    </aside>
  );
}

export { UsherPanel };
