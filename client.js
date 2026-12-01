/**
 * DSH-2D窗口桌宠 browser half.
 *
 * Same shape as the other panel plugins: a nav entry in the sidebar list and a full page in
 * the main slot. Everything the page does goes through the host service at ROUTE, so the
 * pet keeps running while the page is closed and DSH can restart without losing it.
 */
window.__ModuleLoader__.load({
  id: 'dsh-2d-desktop-pet',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useState, useCallback } = React;

    const PANEL = 'dsh-2d-desktop-pet';
    const ROUTE = '/dsh-2d-desktop-pet';

    const MUTED = 'rgba(127,127,127,0.85)';
    const FAINT = 'rgba(127,127,127,0.55)';
    const LINE = '1px solid rgba(127,127,127,0.26)';
    const BLUE = '#4d6bfe';
    const CARD = { border: LINE, borderRadius: 14, padding: 16, background: 'rgba(127,127,127,0.05)' };
    const INPUT = {
      background: 'rgba(127,127,127,0.10)',
      color: 'inherit',
      border: LINE,
      borderRadius: 8,
      padding: '6px 9px',
      font: 'inherit',
      fontSize: 13,
      width: '100%',
      boxSizing: 'border-box',
      outline: 'none',
    };
    const LABEL = { fontSize: 12, color: MUTED, marginBottom: 4, display: 'block' };
    const BUTTON = {
      border: LINE,
      borderRadius: 9,
      padding: '7px 14px',
      font: 'inherit',
      fontSize: 13,
      cursor: 'pointer',
      background: 'rgba(127,127,127,0.08)',
      color: 'inherit',
    };

    function PanelIcon({ size }) {
      const s = size || 18;
      return h('svg', {
        width: s, height: s, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('rect', { x: 2.6, y: 4.2, width: 18.8, height: 15.6, rx: 4 }),
        h('circle', { cx: 12, cy: 13, r: 3.2 }),
        h('path', { d: 'M7.4 8.6c2.6-1.6 6.6-1.6 9.2 0' }));
    }

    // The host pairs every failure with a prompt that tells an assistant how to fix it. It is
    // kept here so the dialog can offer it without threading a state through every catch.
    let lastFailurePrompt = '';

    async function api(path, options) {
      const response = await fetch(ROUTE + path, options);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        const error = new Error(data.error || `${response.status}`);
        error.prompt = data.prompt || '';
        lastFailurePrompt = error.prompt;
        throw error;
      }
      return data;
    }

    const post = (path, body) => api(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    });

    function Switch({ checked, onChange, label, hint }) {
      return h('label', {
        style: { display: 'flex', gap: 10, alignItems: 'flex-start', padding: '7px 0', cursor: 'pointer' },
      },
        h('button', {
          type: 'button',
          role: 'switch',
          'aria-checked': checked ? 'true' : 'false',
          onClick: () => onChange(!checked),
          style: {
            flex: '0 0 auto', width: 38, height: 22, borderRadius: 11, border: LINE, cursor: 'pointer',
            background: checked ? BLUE : 'rgba(127,127,127,0.18)',
            padding: 0, position: 'relative', transition: 'background .15s',
          },
        }, h('span', {
          style: {
            position: 'absolute', top: 2, left: checked ? 18 : 2, width: 16, height: 16,
            borderRadius: '50%', background: '#fff', transition: 'left .15s',
          },
        })),
        h('span', { style: { minWidth: 0 } },
          h('span', { style: { display: 'block', fontSize: 13 } }, label),
          hint ? h('span', { style: { display: 'block', fontSize: 11.5, color: FAINT, marginTop: 2 } }, hint) : null));
    }

    function StatusPill({ running }) {
      return h('span', {
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 10px', borderRadius: 999,
          fontSize: 12, border: LINE,
          color: running ? '#1f9d55' : MUTED,
          background: running ? 'rgba(31,157,85,0.12)' : 'rgba(127,127,127,0.10)',
        },
      },
        h('span', { style: { width: 7, height: 7, borderRadius: '50%', background: running ? '#1f9d55' : 'rgba(127,127,127,0.6)' } }),
        running ? '运行中' : '未运行');
    }

    /** Short success message as a floating toast, so it never shifts the layout. */
    function Toast({ message }) {
      if (!message) return null;
      return h('div', {
        style: {
          position: 'fixed', left: '50%', bottom: 28, transform: 'translateX(-50%)',
          zIndex: 72, maxWidth: '70vw', padding: '8px 16px', borderRadius: 999,
          background: 'rgba(31,157,85,0.96)', color: '#fff', fontSize: 12.5,
          boxShadow: '0 10px 30px rgba(0,0,0,0.28)', pointerEvents: 'none',
          whiteSpace: 'normal', textAlign: 'center',
        },
      }, message);
    }

    /** Failures get their own dialog: the reason, plus a prompt the user can hand to an assistant. */
    function ErrorDialog({ message, prompt, tone, onClose }) {
      const [copied, setCopied] = React.useState(false);
      useEffect(() => {
        if (!message) return undefined;
        const onKey = (event) => { if (event.key === 'Escape') onClose(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [message, onClose]);
      useEffect(() => { if (!message) setCopied(false); }, [message]);
      if (!message) return null;
      const copyPrompt = async () => {
        try {
          await navigator.clipboard.writeText(prompt);
          setCopied(true);
        } catch {
          setCopied(false);
        }
      };
      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 70, background: 'rgba(0,0,0,0.35)',
          display: 'grid', placeItems: 'center', padding: 24,
        },
        onClick: onClose,
      },
        h('div', {
          style: {
            width: 'min(520px, 100%)', maxHeight: '80vh', overflowY: 'auto',
            borderRadius: 14, padding: '18px 18px 14px',
            background: 'var(--dsw-alias-bg-overlay, #26282e)', color: 'inherit',
            border: '1px solid rgba(127,127,127,0.3)', boxShadow: '0 18px 48px rgba(0,0,0,0.35)',
          },
          onClick: (event) => event.stopPropagation(),
        },
          h('div', {
            style: { fontSize: 14, fontWeight: 600, marginBottom: 8, color: tone === 'info' ? BLUE : '#e5484d' },
          }, tone === 'info' ? '交给助手修改' : '操作没有完成'),
          h('div', { style: { fontSize: 13, lineHeight: 1.7, whiteSpace: 'pre-wrap' } }, message),
          prompt
            ? h('div', { style: { marginTop: 12 } },
                h('div', { style: { fontSize: 12, color: MUTED, marginBottom: 4 } },
                  '把下面这段话发给助手，它就知道该怎么修：'),
                h('pre', {
                  style: {
                    margin: 0, padding: '10px 12px', borderRadius: 10, maxHeight: 220, overflow: 'auto',
                    background: 'rgba(127,127,127,0.12)', border: '1px solid rgba(127,127,127,0.22)',
                    fontSize: 11.5, lineHeight: 1.65, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                  },
                }, prompt))
            : null,
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 } },
            prompt
              ? h('button', {
                  type: 'button',
                  onClick: copyPrompt,
                  style: {
                    border: '1px solid rgba(127,127,127,0.35)', borderRadius: 9, padding: '6px 14px',
                    cursor: 'pointer', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 13,
                  },
                }, copied ? '已复制' : '复制提示词')
              : null,
            h('button', {
              type: 'button',
              onClick: onClose,
              style: {
                border: 'none', borderRadius: 9, padding: '6px 16px', cursor: 'pointer',
                background: BLUE, color: '#fff', font: 'inherit', fontSize: 13,
              },
            }, '知道了'))));
    }

    /**
     * The one name prompt the panel uses: exporting an avatar pack and renaming an avatar both
     * need a single line of text, so they share this dialog instead of duplicating it.
     *
     * `request` is `{ title, field, value, confirm, preview, hint }`, where `preview(name)` builds
     * the live line under the input. The dialog never renders `window.prompt`, which Electron
     * does not implement.
     */
    function NameDialog({ request, onCancel, onConfirm }) {
      const [name, setName] = useState('');
      useEffect(() => { if (request) setName(request.value); }, [request]);
      useEffect(() => {
        if (!request) return undefined;
        const onKey = (event) => { if (event.key === 'Escape') onCancel(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [request, onCancel]);
      if (!request) return null;
      const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim();
      const submit = () => { if (clean) onConfirm(clean); };
      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 71, background: 'rgba(0,0,0,0.35)',
          display: 'grid', placeItems: 'center', padding: 24,
        },
        onClick: onCancel,
      },
        h('div', {
          style: {
            width: 'min(420px, 100%)', borderRadius: 14, padding: '18px 18px 14px',
            background: 'var(--dsw-alias-bg-overlay, #26282e)', color: 'inherit',
            border: '1px solid rgba(127,127,127,0.3)', boxShadow: '0 18px 48px rgba(0,0,0,0.35)',
          },
          onClick: (event) => event.stopPropagation(),
        },
          h('div', { style: { fontSize: 14, fontWeight: 600, marginBottom: 10 } }, request.title),
          h('label', { style: LABEL }, request.field),
          h('input', {
            autoFocus: true,
            value: name,
            style: INPUT,
            onFocus: (event) => event.currentTarget.select(),
            onChange: (event) => setName(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') { event.preventDefault(); submit(); }
            },
          }),
          h('div', { style: { fontSize: 11.5, color: FAINT, marginTop: 6, lineHeight: 1.6 } },
            request.preview(clean || request.value),
            h('br'),
            request.hint),
          h('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 } },
            h('button', {
              type: 'button', onClick: onCancel,
              style: { border: LINE, borderRadius: 9, padding: '6px 14px', background: 'transparent', color: 'inherit', font: 'inherit', fontSize: 13, cursor: 'pointer' },
            }, '取消'),
            h('button', {
              type: 'button', onClick: submit, disabled: !clean,
              style: {
                border: 'none', borderRadius: 9, padding: '6px 16px', font: 'inherit', fontSize: 13,
                background: BLUE, color: '#fff', cursor: clean ? 'pointer' : 'default', opacity: clean ? 1 : 0.5,
              },
            }, request.confirm))));
    }

    function PetPage() {
      const [status, setStatus] = useState(null);
      const [form, setForm] = useState(null);
      const [busy, setBusy] = useState('');
      const [error, setError] = useState('');
      const [note, setNote] = useState('');
      const [projects, setProjects] = useState([]);
      const [aiPrompt, setAiPrompt] = useState('');
      const [saveAsRequest, setSaveAsRequest] = useState(null);
      const [renameRequest, setRenameRequest] = useState(null);
      const fileRef = React.useRef(null);

      const loadProjects = useCallback(async () => {
        try {
          const data = await api('/projects');
          setProjects(data.projects || []);
        } catch {
          /* the list is optional */
        }
      }, []);

      const load = useCallback(async () => {
        try {
          const data = await api('/status');
          setStatus(data);
          setForm((current) => {
            const detected = data.detected || {};
            if (!current) {
              return {
                ...data.settings,
                repo: data.settings.repo || detected.repo || '',
                project: data.settings.project || detected.project || '',
              };
            }
            const next = { ...current };
            if (!next.repo && detected.repo) next.repo = detected.repo;
            if (!next.project && detected.project) next.project = detected.project;
            return next;
          });
          setError('');
        } catch (err) {
          setError('无法连接宿主服务：' + (err?.message || err));
        }
      }, []);

      useEffect(() => { void load(); void loadProjects(); }, [load, loadProjects]);

      const patch = (key, value) => setForm((current) => ({ ...(current || {}), [key]: value }));

      const save = async (extra) => {
        setBusy('save');
        setError('');
        try {
          const result = await post('/settings', { ...(form || {}), ...(extra || {}) });
          setForm(result.settings);
          setStatus((current) => (current ? { ...current, settings: result.settings } : current));
          setNote('已保存');
          setTimeout(() => setNote(''), 1500);
        } catch (err) {
          setError('保存失败：' + (err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const start = async () => {
        setBusy('start');
        setError('');
        try {
          await save();
          await post('/start');
          await load();
        } catch (err) {
          setError('启动失败：' + (err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const downloadElectron = async () => {
        setBusy('electron');
        setError('');
        try {
          await post('/electron');
          setNote('Electron 正在后台下载，完成后点「刷新状态」');
          setTimeout(() => setNote(''), 6000);
        } catch (err) {
          setError('下载失败：' + (err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const stop = async () => {
        setBusy('stop');
        setError('');
        try {
          await post('/stop');
          await load();
        } catch (err) {
          setError('停止失败：' + (err?.message || err));
        } finally {
          setBusy('');
        }
      };

      /** Creates a copy project for the assistant and shows the prompt to hand over. */
      const aiFix = async (project) => {
        setBusy('aifix');
        setError('');
        try {
          const data = await post('/ai-fix', { project });
          setProjects(data.projects || []);
          setAiPrompt(data.prompt || '');
          // Copy straight away so the user only has to paste into the conversation.
          try {
            await navigator.clipboard.writeText(data.prompt || '');
            setNote('提示词已复制，粘贴到对话即可开始修改');
            setTimeout(() => setNote(''), 6000);
          } catch {
            /* clipboard may be unavailable; the dialog still shows the text */
          }
        } catch (err) {
          setError('准备失败：' + (err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const upload = async (file) => {
        if (!file) return;
        setBusy('upload');
        setError('');
        try {
          const packed = /\.mavatar$/i.test(file.name || '');
          const slug = String(file.name || 'pet')
            .replace(/\.(png|mavatar)$/i, '')
            .replace(/[^A-Za-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 32);
          const query = '/upload?name=' + encodeURIComponent(slug || 'pet') + (packed ? '&kind=mavatar' : '');
          const response = await fetch(ROUTE + query, {
            method: 'POST',
            headers: { 'content-type': 'application/octet-stream' },
            body: file,
          });
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.error || String(response.status));
          setProjects(data.projects || []);
          if (data.warnings && data.warnings.length) {
            setError('已导入，但：' + data.warnings.join('；'));
          } else {
            setNote(packed ? '已导入形象包 ' + data.project : '已生成形象 ' + data.project);
            setTimeout(() => setNote(''), 2500);
          }
        } catch (err) {
          setError('上传失败：' + (err?.message || err));
        } finally {
          setBusy('');
          if (fileRef.current) fileRef.current.value = '';
        }
      };

      const running = Boolean(status && status.running);

      const header = h('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' } },
        h('div', null,
          h('h1', { style: { fontSize: 19, margin: '0 0 4px', fontWeight: 600 } }, '2D 窗口桌宠'),
          h('div', { style: { fontSize: 12.5, color: MUTED } }, '透明形象 · 贴边吸附 · 跟随窗口 · 麦克风口型')),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h(StatusPill, { running }),
          status && status.version ? h('span', { style: { fontSize: 11.5, color: FAINT } }, 'v' + status.version) : null));

      const controls = h('div', { style: { ...CARD, marginTop: 14 } },
        h('div', { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
          h('button', { style: { ...BUTTON, background: BLUE, borderColor: 'transparent', color: '#fff', opacity: busy ? 0.7 : 1 }, onClick: start, disabled: Boolean(busy) }, '启动桌宠'),
          h('button', { style: BUTTON, onClick: stop, disabled: Boolean(busy) }, '停止'),
          h('button', { style: BUTTON, onClick: () => load(), disabled: Boolean(busy) }, '刷新状态'),
          status && status.electron
            ? h('span', { style: { fontSize: 11.5, color: FAINT, alignSelf: 'center' } }, 'Electron 已就绪')
            : h('button', { style: BUTTON, onClick: downloadElectron, disabled: Boolean(busy) }, '下载 Electron')),
        status && status.pid ? h('div', { style: { marginTop: 10, fontSize: 11.5, color: FAINT } }, 'pid ' + status.pid) : null);

      // Settings must exist before any card reads them; this guard is also the loading state.
      if (!form) {
        return h('div', { style: { padding: 24, color: MUTED } }, error || '正在连接桌宠服务…');
      }

      const sizeCard = h('div', { style: { ...CARD, marginTop: 12 } },
        h('div', { style: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' } },
          h('span', { style: { fontSize: 13, fontWeight: 600 } }, '默认大小'),
          h('span', { style: { fontSize: 12, color: MUTED } }, form.height + ' px')),
        h('input', {
          type: 'range', min: 96, max: 900, step: 1, value: form.height,
          onChange: (event) => patch('height', Number(event.target.value)),
          onMouseUp: () => save(),
          onTouchEnd: () => save(),
          style: { width: '100%', marginTop: 8, accentColor: BLUE },
        }),
        h('div', { style: { display: 'flex', gap: 8, marginTop: 8 } },
          h('button', { style: BUTTON, onClick: () => { patch('height', 200); void save({ height: 200 }); } }, '推荐默认 200')),
        h('div', { style: { fontSize: 11.5, color: FAINT, marginTop: 8 } },
          '这里设定的是默认尺寸：桌宠启动时、右键「还原大小」时都用它。改完约 1.5 秒后自动应用到现在运行的桌宠上。'));

      const behavior = h('div', { style: { ...CARD, marginTop: 12 } },
        h('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 4 } }, '行为'),
        h(Switch, {
          checked: form.mic !== false && form.mic === true,
          onChange: (value) => { patch('mic', value); void save({ mic: value }); },
          label: '跟随麦克风',
          hint: '说话时嘴型实时跟随；音频只在本机处理，不上传',
        }),
        h(Switch, {
          checked: form.sameLayer !== false,
          onChange: (value) => { patch('sameLayer', value); void save({ sameLayer: value }); },
          label: '吸附后与窗口同层',
          hint: '开启：吸附后与窗口同一层级（底部吸附压在窗口上方，顶部吸附在窗口下方，之后打开的窗口会同时盖住两者）；关闭：桌宠始终显示在最上层',
        }));

      const currentProject = (form && form.project) || (status && status.detected && status.detected.project) || '';

      const selectProject = async (name) => {
        setBusy('switch');
        setError('');
        try {
          if (status && status.running) await post('/stop');
          await post('/start', { project: name });
          setForm((current) => (current ? { ...current, project: name } : current));
          await load();
          await loadProjects();
        } catch (err) {
          setError('切换失败：' + (err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const cornerButton = {
        width: 22, height: 22, padding: 0, borderRadius: 11, cursor: 'pointer',
        border: '1px solid rgba(127,127,127,0.35)', background: 'rgba(20,20,20,0.55)',
        color: '#fff', fontSize: 12, lineHeight: 1, display: 'grid', placeItems: 'center',
      };

      /** The card's rename button opens the dialog; the default avatar is not renameable. */
      const openRename = (project) => {
        if (project.fixed) return;
        setRenameRequest({ project, value: project.label || project.name });
      };

      const renameProject = async (project, label) => {
        setBusy('rename');
        setError('');
        try {
          const data = await post('/projects/rename', { project: project.name, label });
          setProjects(data.projects || []);
          setNote('已改名为「' + label + '」');
          setTimeout(() => setNote(''), 2500);
        } catch (err) {
          setError('重命名失败：' + (err?.message || err));
        } finally {
          setBusy('');
        }
      };

      /** Right-click a card: pack it into a .mavatar, optionally asking where to put it. */
      const exportProject = async (project, saveAs, fileName) => {
        setBusy('export');
        setError('');
        try {
          const data = await post('/projects/export', {
            project: project.name,
            saveAs: Boolean(saveAs),
            fileName: fileName || '',
          });
          if (saveAs) {
            setNote(data.savedTo ? '已导出：' + data.savedTo : '已取消导出');
          } else {
            setNote('已输出：' + data.file);
          }
          setTimeout(() => setNote(''), 8000);
        } catch (err) {
          setError('导出失败：' + (err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const deleteProject = async (project) => {
        // The plugin process cannot delete files in the workspace (Windows protects it with a
        // delete-deny), so "remove" means hide here; the files stay for the user to clean up.
        if (!window.confirm('从面板移除形象「' + (project.label || project.name) + '」？\n文件不会被删除，需要时可以在磁盘上手动清理。')) return;
        setBusy('delete');
        setError('');
        try {
          const data = await post('/projects/hide', { project: project.name });
          setProjects(data.projects || []);
          await load();
          if (data.folder) {
            setAiPrompt('');
            setNote('已从面板移除；文件夹仍在：' + data.folder);
            setTimeout(() => setNote(''), 6000);
          }
        } catch (err) {
          setError('移除失败：' + (err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const avatarCard = (project) => {
        const selected = project.name === currentProject;
        const ready = project.status === 'ready';
        return h('div', {
          key: project.name,
          style: {
            width: 132, borderRadius: 12, overflow: 'hidden', position: 'relative',
            border: selected ? '2px solid ' + BLUE : '1px solid rgba(127,127,127,0.26)',
            background: 'transparent',
          },
        },
          h('div', {
            role: 'button',
            tabIndex: 0,
            title: ready ? '点击使用这个形象（右键另存为 .mavatar）' : '正在生成…',
            onClick: () => ready && !busy && selectProject(project.name),
            onContextMenu: (event) => {
              event.preventDefault();
              if (!ready || busy) return;
              setSaveAsRequest({ project, value: project.label || project.name });
            },
            style: { cursor: ready ? 'pointer' : 'default' },
          },
            h('div', {
              style: {
                width: '100%', aspectRatio: '1 / 1', overflow: 'hidden',
                background: 'rgba(127,127,127,0.08)', display: 'grid', placeItems: 'center',
              },
            },
              project.preview
                ? h('img', {
                    src: ROUTE + project.preview,
                    alt: project.label || project.name,
                    style: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
                  })
                : h('span', { style: { fontSize: 12, color: FAINT } }, ready ? '无预览' : '生成中…')),
            h('div', { style: { padding: '6px 9px 8px', fontSize: 12 } },
              h('span', {
                style: { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                title: project.label || project.name,
              }, project.label || project.name),
              selected ? h('span', { style: { fontSize: 10.5, color: BLUE } }, '使用中') : null)),
          h('div', { style: { position: 'absolute', right: 6, bottom: 6, display: 'flex', gap: 4 } },
            h('button', {
              type: 'button',
              title: 'AI 修改（基于副本，不影响这个形象）',
              disabled: Boolean(busy),
              style: { ...cornerButton, width: 26, fontSize: 10, color: BLUE },
              onClick: (event) => { event.stopPropagation(); void aiFix(project.name); },
            }, busy === 'aifix' ? '…' : 'AI'),
            project.fixed ? null : h('button', {
              type: 'button', title: '重命名', style: cornerButton,
              disabled: Boolean(busy),
              onClick: (event) => { event.stopPropagation(); openRename(project); },
            }, '\u270e'),
            project.fixed ? null : h('button', {
              type: 'button', title: '从面板移除', style: cornerButton,
              onClick: (event) => { event.stopPropagation(); void deleteProject(project); },
            }, '\u2715')));
      };

      const addCard = h('button', {
        type: 'button',
        onClick: () => fileRef.current && fileRef.current.click(),
        disabled: Boolean(busy),
        style: {
          width: 132, minHeight: 168, borderRadius: 12,
          border: '1px dashed rgba(127,127,127,0.4)',
          background: 'transparent', color: MUTED, cursor: 'pointer', font: 'inherit',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6,
        },
      },
        h('span', { style: { fontSize: 26, lineHeight: 1 } }, busy === 'upload' ? '…' : '+'),
        h('span', { style: { fontSize: 12, textAlign: 'center', lineHeight: 1.5 } },
          busy === 'upload' ? '生成中…' : '添加形象'));

      const avatarGrid = h('div', {
        style: { ...CARD, marginTop: 12 },
      },
        h('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 10 } }, '形象'),
        h('div', { style: { display: 'flex', gap: 12, flexWrap: 'wrap' } },
          projects.map(avatarCard),
          addCard),
        h('input', {
          ref: fileRef,
          type: 'file',
          accept: 'image/png,.mavatar',
          style: { display: 'none' },
          onChange: (event) => upload(event.target.files && event.target.files[0]),
        }),
        h('div', { style: { fontSize: 11.5, color: FAINT, marginTop: 10, lineHeight: 1.8 } },
          h('div', { style: { color: MUTED, marginBottom: 2 } }, '点「+」选择文件：'),
          h('div', null, '· PNG 图片：纯色背景（白色/绿色/任意纯色）会被自动去掉，你不需要自己抠图'),
          h('div', null, '· 抠不干净时，把背景换成纯绿 #00FF00 再上传即可'),
          h('div', null, '· 高度 ≥ 800 px、宽度 ≥ 400 px'),
          h('div', null, '· 正面、头肩出镜，头顶和肩部都在画面内'),
          h('div', null, '· 最好是闭嘴微笑：引擎把闭合的嘴撑开做口型，原图张嘴说话会变形'),
          h('div', null, '· 也接受 .mavatar 形象包，选中立即可用'),
          h('div', { style: { color: MUTED, marginTop: 2 } },
            '· 右键卡片「另存为」导出 .mavatar；右下角 ✎ 改显示名称（默认形象不可改）')));

      const footer = h('div', { style: { marginTop: 14, fontSize: 11.5, color: FAINT, lineHeight: 1.7 } },
        h('div', null, '日志：' + (status?.logPath || '%APPDATA%\\dsh-2d-desktop-pet\\pet.log')));

      return h('div', {
        style: {
          // The main slot gives no scrolling of its own; without this the lower cards are cut off.
          height: '100%',
          maxHeight: '100%',
          overflowY: 'auto',
          overflowX: 'hidden',
          boxSizing: 'border-box',
          padding: '18px 20px 40px',
        },
      },
        h('div', { style: { maxWidth: 780, margin: '0 auto' } },
          header, controls, sizeCard, behavior, avatarGrid, footer),
        h(ErrorDialog, { message: error, prompt: lastFailurePrompt, onClose: () => { setError(''); lastFailurePrompt = ''; } }),
        h(Toast, { message: note }),
        h(NameDialog, {
          request: saveAsRequest && {
            title: '另存为形象包',
            field: '文件名',
            value: saveAsRequest.value,
            confirm: '选择文件夹并导出',
            preview: (name) => '将保存为：' + name + '.mavatar',
            hint: '接着选择一个文件夹；同名文件已存在时会自动加序号，不会覆盖。',
          },
          onCancel: () => setSaveAsRequest(null),
          onConfirm: (name) => {
            const project = saveAsRequest ? saveAsRequest.project : null;
            setSaveAsRequest(null);
            if (project) void exportProject(project, true, name);
          },
        }),
        h(NameDialog, {
          request: renameRequest && {
            title: '给形象起个名字',
            field: '显示名称',
            value: renameRequest.value,
            confirm: '保存',
            preview: (name) => '显示为：' + name,
            hint: '只改面板里的显示名称，形象文件不受影响。',
          },
          onCancel: () => setRenameRequest(null),
          onConfirm: (name) => {
            const project = renameRequest ? renameRequest.project : null;
            setRenameRequest(null);
            if (project) void renameProject(project, name);
          },
        }),
        h(ErrorDialog, {
          message: aiPrompt ? '已创建副本形象，把这段话发给助手即可开始修改' : '',
          prompt: aiPrompt,
          tone: 'info',
          onClose: () => setAiPrompt(''),
        }));
    }

    return {
      name: 'dsh-2d-desktop-pet',
      inject: ['slots'],
      apply(ctx) {
        try {
          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL,
            order: 7,
            label: () => '2D窗口桌宠',
          }, PanelIcon));
        } catch (err) {
          console.warn('[dsh-2d-desktop-pet] sidebar registration failed', err);
        }
        try {
          ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: PANEL,
          }, PetPage));
        } catch (err) {
          console.warn('[dsh-2d-desktop-pet] main panel registration failed', err);
        }
      },
    };
  },
});
