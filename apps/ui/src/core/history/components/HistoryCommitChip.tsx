import { GitCommitHorizontal } from 'lucide-react';
import { Tip } from '@/core/components/ui/Tip';
import type { HistoryGitInfo } from '../types';

/** Which version of the .void file sent a history entry (#641). */
export const HistoryCommitChip = ({ git }: { git?: HistoryGitInfo }) => {
  if (!git) return null;
  const label = git.oldVersion
    ? `Sent from the old version of this file at ${git.shortHash}`
    : `File was at ${git.shortHash}${git.dirty ? ', with uncommitted changes' : ''}`;
  return (
    <Tip
      side="top"
      label={
        <span className="flex flex-col gap-0.5 max-w-[280px]">
          <span>{label}</span>
          {git.subject && <span className="text-text truncate">{git.subject}</span>}
        </span>
      }
    >
      <span
        className={`flex items-center gap-0.5 px-1 py-0.5 rounded text-[9px] font-mono border cursor-default ${
          git.oldVersion ? 'bg-accent/15 text-accent border-accent/30' : 'bg-muted/40 text-comment border-border'
        }`}
      >
        <GitCommitHorizontal size={9} />
        {git.shortHash}
        {git.dirty && !git.oldVersion && '*'}
      </span>
    </Tip>
  );
};

/** Search by commit: a query matches the start of the full or short hash. */
export const matchesCommit = (git: HistoryGitInfo | undefined, q: string) =>
  !!git && q.length >= 4 && (git.commit.startsWith(q) || git.shortHash.startsWith(q));
