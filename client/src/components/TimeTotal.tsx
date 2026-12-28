import { Clock } from 'lucide-react';
import { formatDuration } from '@/lib/format';
import { cn } from '@/lib/utils';

interface TimeTotalProps {
  seconds: number;
  running: boolean;
  className?: string;
  label?: string;
}

export function TimeTotal({ seconds, running, className, label }: TimeTotalProps) {
  return (
    <span
      className={cn('inline-flex items-center gap-1 tabular-nums', running && 'text-primary', className)}
      title={running ? 'Includes the running timer' : 'Total tracked time'}
    >
      <Clock className="h-3.5 w-3.5 shrink-0" />
      {label && <span className="font-normal text-muted-foreground">{label}</span>}
      <span className="font-medium">{formatDuration(seconds)}</span>
      {running && <span className="text-xs">● running</span>}
    </span>
  );
}
