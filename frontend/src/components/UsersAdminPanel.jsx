import React, { useState, useEffect } from 'react';
import { X, Pencil, Trash2 } from 'lucide-react';
import CustomSelect from './CustomSelect';
import Portal from './Portal';

export default function UsersAdminPanel({ apiToken, apiUrl, focusTarget, onFocusConsumed }) {
    const [users, setUsers] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [showCreateModal, setShowCreateModal] = useState(false);
    
    // Form fields
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [role, setRole] = useState('student');
    const [maxVcpus, setMaxVcpus] = useState(4);
    const [maxRamMb, setMaxRamMb] = useState(4096);
    const [maxVms, setMaxVms] = useState(2);
    const [maxStorageGb, setMaxStorageGb] = useState(40);

    // Edit user fields
    const [editingUser, setEditingUser] = useState(null);
    const [editMaxVcpus, setEditMaxVcpus] = useState(4);
    const [editMaxRamMb, setEditMaxRamMb] = useState(4096);
    const [editMaxVms, setEditMaxVms] = useState(2);
    const [editMaxStorageGb, setEditMaxStorageGb] = useState(40);
    const [editPassword, setEditPassword] = useState('');

    const handleStartEdit = (user) => {
        setEditingUser(user);
        setEditMaxVcpus(user.max_vcpus);
        setEditMaxRamMb(user.max_ram_mb);
        setEditMaxVms(user.max_vms);
        setEditMaxStorageGb(user.max_storage_gb);
        setEditPassword('');
    };

    const handleEditUser = async (e) => {
        e.preventDefault();
        try {
            const res = await fetch(`${apiUrl}/api/auth/users/${editingUser.id}`, {
                method: 'PUT',
                headers: getHeaders(),
                body: JSON.stringify({
                    max_vcpus: Number(editMaxVcpus),
                    max_ram_mb: Number(editMaxRamMb),
                    max_vms: Number(editMaxVms),
                    max_storage_gb: Number(editMaxStorageGb),
                    password: editPassword || null
                })
            });
            if (!res.ok) {
                const data = await res.json();
                throw new Error(data.detail || 'Ошибка изменения пользователя');
            }
            
            setEditingUser(null);
            fetchUsers();
        } catch (err) {
            alert(err.message || 'Ошибка изменения пользователя');
        }
    };

    const getHeaders = () => ({
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json'
    });

    const fetchUsers = async () => {
        setLoading(true);
        try {
            const res = await fetch(`${apiUrl}/api/auth/users`, {
                headers: { 'Authorization': `Bearer ${apiToken}` }
            });
            if (!res.ok) {
                const data = await res.json();
                throw new Error(data.detail || 'Ошибка при загрузке списка пользователей');
            }
            const data = await res.json();
            setUsers(data);
            setError('');
        } catch (err) {
            setError(err.message || 'Ошибка при загрузке списка пользователей');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchUsers();
    }, [apiUrl, apiToken]);

    useEffect(() => {
        if (loading || !focusTarget || focusTarget.kind !== 'quota') return;
        const found = users.find(u => u.username === focusTarget.username);
        if (found) {
            handleStartEdit(found);
        }
        if (onFocusConsumed) onFocusConsumed();
    }, [loading, users, focusTarget?.ts]);

    const handleCreateUser = async (e) => {
        e.preventDefault();
        try {
            const res = await fetch(`${apiUrl}/api/auth/register`, {
                method: 'POST',
                headers: getHeaders(),
                body: JSON.stringify({
                    username,
                    password,
                    role,
                    max_vcpus: Number(maxVcpus),
                    max_ram_mb: Number(maxRamMb),
                    max_vms: Number(maxVms),
                    max_storage_gb: Number(maxStorageGb)
                })
            });
            if (!res.ok) {
                const data = await res.json();
                throw new Error(data.detail || 'Ошибка создания пользователя');
            }
            
            setShowCreateModal(false);
            // Reset form
            setUsername('');
            setPassword('');
            setRole('student');
            setMaxVcpus(4);
            setMaxRamMb(4096);
            setMaxVms(2);
            setMaxStorageGb(40);
            
            fetchUsers();
        } catch (err) {
            alert(err.message || 'Ошибка создания пользователя');
        }
    };

    const handleDeleteUser = async (userId) => {
        if (!confirm('Вы уверены, что хотите удалить этого пользователя и все его ресурсы?')) return;
        try {
            const res = await fetch(`${apiUrl}/api/auth/users/${userId}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${apiToken}` }
            });
            if (!res.ok) {
                const data = await res.json();
                throw new Error(data.detail || 'Ошибка при удалении пользователя');
            }
            fetchUsers();
        } catch (err) {
            alert(err.message || 'Ошибка при удалении пользователя');
        }
    };

    const generatePassword = () => {
        const chars = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$';
        let pass = '';
        for (let i = 0; i < 12; i++) {
            pass += chars.charAt(Math.floor(Math.random() * chars.length));
        }
        setPassword(pass);
    };

    return (
        <div className="panel-container">
            <div className="panel-header">
                <div>
                    <p className="panel-subtitle">Регистрация студентов и настройка квот</p>
                </div>
                <button className="btn btn-primary" onClick={() => setShowCreateModal(true)}>
                    + Создать пользователя
                </button>
            </div>

            {error && <div className="alert alert-danger">{error}</div>}

            {loading ? (
                <div style={{ display: 'flex', justifyContent: 'center', padding: '40px' }}>
                    <div className="spinner"></div>
                </div>
            ) : (
                <div className="table-responsive">
                    <table className="table">
                        <thead>
                            <tr>
                                <th>ID</th>
                                <th>Имя пользователя</th>
                                <th>Роль</th>
                                <th>Лимит CPU</th>
                                <th>Лимит RAM (МБ)</th>
                                <th>Лимит ВМ</th>
                                <th>Лимит диска (ГБ)</th>
                                <th>Действия</th>
                            </tr>
                        </thead>
                        <tbody>
                            {users.map(u => (
                                <tr key={u.id}>
                                    <td>{u.id}</td>
                                    <td style={{ fontWeight: 'bold' }}>{u.username}</td>
                                    <td>
                                        <span className={`badge ${u.role === 'admin' ? 'badge-success' : 'badge-warning'}`}>
                                            {u.role === 'admin' ? 'Админ' : 'Студент'}
                                        </span>
                                    </td>
                                    <td>{u.max_vcpus} Cores</td>
                                    <td>{u.max_ram_mb} MB</td>
                                    <td>{u.max_vms} VMs</td>
                                    <td>{u.max_storage_gb} GB</td>
                                    {/* Иконки, а не подписи: две кнопки с
                                        текстом не помещались в колонку и
                                        переносились одна под другую —
                                        выглядело как наложение. nowrap
                                        держит их в одной строке при любой
                                        ширине таблицы. */}
                                    <td style={{ whiteSpace: 'nowrap' }}>
                                        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                                            <button
                                                className="btn btn-secondary btn-icon"
                                                onClick={() => handleStartEdit(u)}
                                                title="Редактировать лимиты"
                                            >
                                                <Pencil size={14} />
                                            </button>
                                            <button
                                                className="btn btn-secondary btn-icon"
                                                onClick={() => handleDeleteUser(u.id)}
                                                title="Удалить пользователя"
                                                style={{ color: '#ef4444', borderColor: '#fee2e2' }}
                                            >
                                                <Trash2 size={14} />
                                            </button>
                                        </div>
                                    </td>
                                </tr>
                            ))}
                            {users.length === 0 && (
                                <tr>
                                    <td colSpan="8" style={{ textAlign: 'center', padding: '20px', color: 'var(--text-muted)' }}>
                                        Нет зарегистрированных пользователей
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            )}

            {showCreateModal && (
                <Portal>
                <div className="slide-over-overlay" onClick={() => setShowCreateModal(false)}>
                    <div className="slide-over-content" onClick={e => e.stopPropagation()}>
                        <div className="slide-over-header">
                            <h2>Создание нового пользователя</h2>
                            <button className="btn-close" onClick={() => setShowCreateModal(false)} type="button">
                                <X size={18} />
                            </button>
                        </div>
                        <form onSubmit={handleCreateUser}>
                            <div className="slide-over-body">
                                <div className="input-group">
                                    <label className="input-label">Имя пользователя</label>
                                    <input 
                                        type="text" 
                                        className="form-control" 
                                        value={username} 
                                        onChange={e => setUsername(e.target.value)} 
                                        required 
                                        placeholder="Например, ivan_ivanov"
                                    />
                                </div>

                                <div className="input-group">
                                    <label className="input-label">Пароль</label>
                                    <div style={{ display: 'flex', gap: '10px' }}>
                                        <input 
                                            type="text" 
                                            className="form-control" 
                                            value={password} 
                                            onChange={e => setPassword(e.target.value)} 
                                            required
                                            placeholder="Сложный пароль"
                                        />
                                        <button type="button" className="btn btn-secondary" onClick={generatePassword}>
                                            Генер.
                                        </button>
                                    </div>
                                </div>

                                <div className="input-group">
                                    <label className="input-label">Роль</label>
                                    <CustomSelect 
                                        value={role} 
                                        onChange={e => setRole(e.target.value)}
                                        options={[
                                            { value: 'student', label: 'Студент' },
                                            { value: 'admin', label: 'Преподаватель (Администратор)' }
                                        ]}
                                    />
                                </div>

                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '15px', marginTop: '15px' }}>
                                    <div className="input-group">
                                        <label className="input-label">Лимит CPU (ядер)</label>
                                        <input 
                                            type="number" 
                                            className="form-control" 
                                            value={maxVcpus} 
                                            onChange={e => setMaxVcpus(e.target.value)} 
                                            min="1" 
                                            required
                                        />
                                    </div>
                                    <div className="input-group">
                                        <label className="input-label">Лимит RAM (МБ)</label>
                                        <input 
                                            type="number" 
                                            className="form-control" 
                                            value={maxRamMb} 
                                            onChange={e => setMaxRamMb(e.target.value)} 
                                            min="256" 
                                            step="256"
                                            required
                                        />
                                    </div>
                                    <div className="input-group">
                                        <label className="input-label">Лимит ВМ (шт)</label>
                                        <input 
                                            type="number" 
                                            className="form-control" 
                                            value={maxVms} 
                                            onChange={e => setMaxVms(e.target.value)} 
                                            min="1" 
                                            required
                                        />
                                    </div>
                                    <div className="input-group">
                                        <label className="input-label">Лимит диска (ГБ)</label>
                                        <input 
                                            type="number" 
                                            className="form-control" 
                                            value={maxStorageGb} 
                                            onChange={e => setMaxStorageGb(e.target.value)} 
                                            min="5" 
                                            required
                                        />
                                    </div>
                                </div>
                            </div>

                            <div className="slide-over-actions">
                                <button type="button" className="btn btn-secondary" onClick={() => setShowCreateModal(false)}>
                                    Отмена
                                </button>
                                <button type="submit" className="btn btn-primary">
                                    Создать
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
                </Portal>
            )}

            {editingUser && (
                <Portal>
                <div className="slide-over-overlay" onClick={() => setEditingUser(null)}>
                    <div className="slide-over-content" onClick={e => e.stopPropagation()}>
                        <div className="slide-over-header">
                            <h2>Редактирование пользователя: {editingUser.username}</h2>
                            <button className="btn-close" onClick={() => setEditingUser(null)} type="button">
                                <X size={18} />
                            </button>
                        </div>
                        <form onSubmit={handleEditUser}>
                            <div className="slide-over-body">
                                <div className="input-group">
                                    <label className="input-label">Новый пароль (оставьте пустым, чтобы не менять)</label>
                                    <input 
                                        type="text" 
                                        className="form-control" 
                                        value={editPassword} 
                                        onChange={e => setEditPassword(e.target.value)} 
                                        placeholder="Введите новый пароль, если хотите изменить"
                                    />
                                </div>

                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '15px', marginTop: '15px' }}>
                                    <div className="input-group">
                                        <label className="input-label">Лимит CPU (ядер)</label>
                                        <input 
                                            type="number" 
                                            className="form-control" 
                                            value={editMaxVcpus} 
                                            onChange={e => setEditMaxVcpus(e.target.value)} 
                                            min="1" 
                                            required
                                        />
                                    </div>
                                    <div className="input-group">
                                        <label className="input-label">Лимит RAM (МБ)</label>
                                        <input 
                                            type="number" 
                                            className="form-control" 
                                            value={editMaxRamMb} 
                                            onChange={e => setEditMaxRamMb(e.target.value)} 
                                            min="256" 
                                            step="256"
                                            required
                                        />
                                    </div>
                                    <div className="input-group">
                                        <label className="input-label">Лимит ВМ (шт)</label>
                                        <input 
                                            type="number" 
                                            className="form-control" 
                                            value={editMaxVms} 
                                            onChange={e => setEditMaxVms(e.target.value)} 
                                            min="1" 
                                            required
                                        />
                                    </div>
                                    <div className="input-group">
                                        <label className="input-label">Лимит диска (ГБ)</label>
                                        <input 
                                            type="number" 
                                            className="form-control" 
                                            value={editMaxStorageGb} 
                                            onChange={e => setEditMaxStorageGb(e.target.value)} 
                                            min="5" 
                                            required
                                        />
                                    </div>
                                </div>
                            </div>

                            <div className="slide-over-actions">
                                <button type="button" className="btn btn-secondary" onClick={() => setEditingUser(null)}>
                                    Отмена
                                </button>
                                <button type="submit" className="btn btn-primary">
                                    Сохранить
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
                </Portal>
            )}
        </div>
    );
}
