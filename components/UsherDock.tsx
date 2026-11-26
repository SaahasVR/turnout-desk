'use client';

// Docks the analyst on the right of every screen. It lives in the root layout, so a conversation survives moving
// between screens; the view (copy of the data and date) is read from the URL.
import { useSearchParams } from 'next/navigation';
import UsherPanel from '@/components/usher/UsherPanel';
import { parseView } from '@/lib/scope';

export default function UsherDock() {
  const params = useSearchParams();
  const view = parseView(params);
  return (
    <div className="usher-dock">
      <UsherPanel workspace={view.workspace} asOf={view.asOf} />
    </div>
  );
}
