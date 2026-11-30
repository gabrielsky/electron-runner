import React, { useEffect, useRef } from 'react';
import { Eraser, Terminal, X } from 'lucide-react';
import type { ProjectLogEntry } from '@shared/types';

interface LogPanelProps {
  projectName: string;
  logs: ProjectLogEntry[];
  onClear: () => void;
  onClose: () => void;
}

export const LogPanel: React.FC<LogPanelProps> = ({
  projectName,
  logs,
  onClear,
  onClose,
}) => {
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = bodyRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [logs]);

  return (
    <div className="log-panel">
      <div className="log-header">
        <div className="log-title">
          <Terminal size={13} />
          <span>日志</span>
          <strong>{projectName}</strong>
        </div>
        <div className="card-tools">
          <button className="icon-btn" title="清空日志" onClick={onClear}>
            <Eraser size={13} />
          </button>
          <button className="icon-btn" title="收起日志面板" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="log-body" ref={bodyRef}>
        {logs.length === 0 ? (
          <div className="log-empty">暂无输出日志，点击项目按钮执行命令后将在此实时显示。</div>
        ) : (
          logs.map((entry) => (
            <div key={entry.id} className={`log-line ${entry.stream}`}>
              {entry.text}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
