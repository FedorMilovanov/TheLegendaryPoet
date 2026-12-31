import { ArrowRight } from 'lucide-react';
import { CommandItem } from './commandItems';

interface CommandResultProps {
  item: CommandItem;
  active: boolean;
  optionId: string;
  onSelect: () => void;
}

export default function CommandResult({ item, active, optionId, onSelect }: CommandResultProps) {
  return (
    <button
      type="button"
      id={optionId}
      role="option"
      aria-selected={active}
      tabIndex={-1}
      onClick={onSelect}
      data-active={active ? 'true' : 'false'}
      className="theme-modal-result w-full rounded-2xl border p-4 text-left transition hover:border-cyan-400/25"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="command-title theme-text font-serif text-lg font-bold">{item.label}</div>
          <div className="theme-functional-muted line-clamp-1 text-xs">{item.description}</div>
          <div className="command-kind theme-control-action mt-2 text-[10px] font-bold uppercase tracking-[0.16em]">{item.group}</div>
        </div>
        <ArrowRight size={16} className="command-arrow theme-control-action mt-1 flex-shrink-0" />
      </div>
    </button>
  );
}