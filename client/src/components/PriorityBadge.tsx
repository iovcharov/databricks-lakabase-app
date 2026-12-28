import { Badge } from '@databricks/appkit-ui/react';
import type { Priority } from '@/lib/api';
import { PRIORITY_CLASS, PRIORITY_LABEL } from '@/lib/format';

export function PriorityBadge({ priority }: { priority: Priority }) {
  return <Badge className={PRIORITY_CLASS[priority]}>{PRIORITY_LABEL[priority]}</Badge>;
}
