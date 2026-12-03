import React, { useState, useEffect, useRef, useMemo } from 'react';
import { RefreshCw, Terminal as TerminalIcon, FileText, Play, Trash2, AlertTriangle, Search } from 'lucide-react';
import CustomSelect from './CustomSelect';

const InfraPanel = () => {
  const [selectedService, setSelectedService] = useState('backend');
  const [logsText, setLogsText] = useState('');
  const [logsLoading, setLogsLoading] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [logSearch, setLogSearch] = useState('');

  const [command, setCommand] = useState('');
  const [cmdOutput, setCmdOutput] = useState('');
  const [cmdLoading, setCmdLoading] = useState(false);

  const logsEndRef = useRef(null);
  const cmdOutputEndRef = useRef(null);

  const fetchLogs = async () => {
    setLogsLoading(true);
    try {
      const response = await fetch(`/api/infra/logs?service=${selectedService}&tail=400`);
      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(errData.detail || 'Logs unavailable');
      }
      const data = await response.json();
      setLogsText(data.logs || 'Логи пусты.');
    } catch (err) {
      setLogsText(`Ошибка загрузки логов: ${err.message}`);
    } finally {
      setLogsLoading(false);
    }
  };

  const executeCommand = async (cmdToRun = null) => {
    const finalCmd = cmdToRun !== null ? cmdToRun : command;
    if (!finalCmd.trim()) return;
    setCmdLoading(true);
    setCmdOutput(prev => prev + `\n$ ${finalCmd}\n`);
    try {
      const response = await fetch('/api/infra/execute-command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: finalCmd })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || 'Ошибка выполнения');
      setCmdOutput(prev => prev + data.output + '\n');
      if (cmdToRun === null) setCommand('');
    } catch (err) {
      setCmdOutput(prev => prev + `Ошибка: ${err.message}\n`);
    } finally {
      setCmdLoading(false);
    }
  };

  useEffect(() => {
    fetchLogs();
  }, [selectedService]);

  useEffect(() => {
    let interval;
    if (autoRefresh) {
      interval = setInterval(fetchLogs, 4000);
    }
    return () => clearInterval(interval);
  }, [autoRefresh, selectedService]);

  useEffect(() => {
    if (logsEndRef.current) logsEndRef.current.scrollIntoView({ behavior: 'smooth' });
  }, [logsText, onlyErrors]);

  useEffect(() => {
    if (cmdOutputEndRef.current) cmdOutputEndRef.current.scrollIntoView({ behavior: 'smooth' });
  }, [cmdOutput]);

  const filteredLines = useMemo(() => {
    const lines = (logsText || '').split('\n');
    const q = logSearch.trim().toLowerCase();
    return lines.filter((ln) => {
      if (onlyErrors) {
        const low = ln.toLowerCase();
        const isErrLine =
          low.includes('ошибка хостинга') ||
          low.includes('во время чего') ||
          low.includes('где именно') ||
          low.includes('как произошло') ||
          low.includes('стектрейс') ||
          low.includes('[error]') ||
          low.includes('[warning]') ||
          low.includes('traceback') ||
          low.includes('exception') ||
          low.includes('file "') ||
          ln.startsWith('====');
        if (!isErrLine) return false;
      }
      if (q && !ln.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [logsText, onlyErrors, logSearch]);

  const quickCommands = [
    { name: 'Диски', cmd: 'df -h' },
    { name: 'Память', cmd: 'free -m' },
    { name: 'Контейнеры', cmd: 'docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"' },
    { name: 'Поды K3s', cmd: 'kubectl get pods -A' },
    { name: 'Сеть (IP)', cmd: 'ip -br addr' },
    { name: 'Аптайм', cmd: 'uptime' },
    { name: 'IPTables NAT', cmd: 'iptables -t nat -vnL --line-numbers' }
  ];

  const renderLogLine = (line, idx) => {
    let color = 'var(--terminal-fg)';
    let fontWeight = 400;
    if (line.includes('[ОШИБКА ХОСТИНГА]') || line.includes('[ERROR]') || line.includes('КАК ПРОИЗОШЛО')) {
      color = '#f87171';
      fontWeight = 600;
    } else if (line.includes('ВО ВРЕМЯ ЧЕГО') || line.includes('ГДЕ ИМЕННО')) {
      color = '#fbbf24';
      fontWeight = 600;
    } else if (line.includes('[WARNING]') || line.includes('Traceback')) {
      color = '#fb923c';
    }
    return (
      <div key={idx} style={{ color, fontWeight, lineHeight: 1.45 }}>
        {line}
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      <div>
        <h2 className="section-title" style={{ margin: 0 }}>
          <TerminalIcon size={20} color="var(--accent-primary)" />
          Инфраструктура и Логи
        </h2>
        <p className="text-muted" style={{ margin: '4px 0 0', fontSize: '0.9rem' }}>
          Хостовый уровень (KubeVirt + Docker) и подробная диагностика сбоев
        </p>
      </div>

      {/* Docker Logs */}
      <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <h3 className="section-title" style={{ margin: 0 }}>
            <FileText size={18} /> Логи служб хостинга
          </h3>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
            <CustomSelect
              value={selectedService}
              onChange={(e) => setSelectedService(e.target.value)}
              style={{ width: '240px' }}
              options={[
                { value: 'backend', label: 'FastAPI Бэкенд (API)' },
                { value: 'worker', label: 'Фоновый воркер (ВМ / Задачи)' },
                { value: 'caddy', label: 'Прокси доменов (Caddy)' },
                { value: 'frontend', label: 'Веб-панель (Nginx)' },
                { value: 'db', label: 'База данных Postgres' },
                { value: 'orchestrator', label: 'Go-Оркестратор' }
              ]}
            />
            <button
              type="button"
              className={`btn btn-sm ${onlyErrors ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setOnlyErrors(v => !v)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
            >
              <AlertTriangle size={14} /> Только ошибки
            </button>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem', cursor: 'pointer', color: 'var(--text-secondary)' }}>
              <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
              Авто (4с)
            </label>
            <button className="btn btn-secondary btn-icon" onClick={fetchLogs} disabled={logsLoading} title="Обновить логи">
              <RefreshCw size={14} className={logsLoading ? 'spinner' : ''} />
            </button>
          </div>
        </div>

        <div style={{ position: 'relative' }}>
          <Search size={14} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
          <input
            type="text"
            className="form-control"
            style={{ paddingLeft: '36px', fontFamily: 'var(--font-mono)', fontSize: '0.82rem' }}
            placeholder="Поиск по логам (файл, строка, код обращения, имя ВМ)..."
            value={logSearch}
            onChange={(e) => setLogSearch(e.target.value)}
          />
        </div>

        <div style={{ height: '420px', background: 'var(--terminal-bg)', borderRadius: 'var(--radius-md)', padding: '16px', color: 'var(--terminal-fg)', fontFamily: 'var(--font-mono)', fontSize: '0.78rem', overflowY: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {filteredLines.length > 0 && filteredLines.some(l => l.trim() !== '') ? (
            <>
              {filteredLines.map(renderLogLine)}
              <div ref={logsEndRef} />
            </>
          ) : (
            <div style={{ color: 'var(--terminal-muted)', textAlign: 'center', marginTop: '120px' }}>
              {onlyErrors ? 'В выбранном контейнере диагностических ошибок не найдено.' : 'Нет логов'}
            </div>
          )}
        </div>
      </div>

      {/* Host Terminal */}
      <div className="glass-card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
        <div>
          <h3 className="section-title" style={{ margin: 0 }}>
            <TerminalIcon size={18} /> Консоль хост-сервера
          </h3>
          <p className="text-muted" style={{ margin: '4px 0 0', fontSize: '0.85rem' }}>Команды выполняются на хосте с root правами.</p>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {quickCommands.map((qc) => (
            <button key={qc.name} className="btn btn-secondary" style={{ fontSize: '0.8rem' }} onClick={() => executeCommand(qc.cmd)} disabled={cmdLoading}>
              {qc.name}
            </button>
          ))}
        </div>

        <div style={{ height: '250px', background: 'var(--terminal-bg)', borderRadius: 'var(--radius-md)', padding: '16px', color: '#10b981', fontFamily: 'var(--font-mono)', fontSize: '0.8rem', overflowY: 'auto', whiteSpace: 'pre-wrap' }}>
          {cmdOutput ? (
            <>
              {cmdOutput}
              <div ref={cmdOutputEndRef} />
            </>
          ) : (
            <span style={{ color: 'var(--terminal-muted)' }}>Терминал готов...</span>
          )}
        </div>

        <form onSubmit={(e) => { e.preventDefault(); executeCommand(); }} style={{ display: 'flex', gap: '8px' }}>
          <input
            type="text"
            className="form-control"
            placeholder="Введите команду..."
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            disabled={cmdLoading}
            style={{ fontFamily: 'var(--font-mono)' }}
          />
          <button type="submit" className="btn btn-primary" disabled={cmdLoading || !command.trim()}>
            {cmdLoading ? <span className="spinner"/> : <Play size={14} />} Запуск
          </button>
          {cmdOutput && (
            <button type="button" className="btn btn-secondary btn-icon" onClick={() => setCmdOutput('')}>
              <Trash2 size={14} />
            </button>
          )}
        </form>
      </div>
    </div>
  );
};

export default InfraPanel;
