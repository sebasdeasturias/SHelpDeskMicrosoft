// dashboard-coordinador.js
const API = window.API_BASE_URL || 'http://localhost:8000/api';

function esc(v) {
    return String(v == null ? '' : v)
        .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const state = {
    tickets: [],
    reportes: [],
    lastSync: '1970-01-01T00:00:00Z',
    authToken: localStorage.getItem('token') || sessionStorage.getItem('token'),
    chatHistory: [],
    attachedTicket: null,
    isChatLoading: false,
    currentPage: 'kanban',
    userData: null
};

// Mapeo de estados de la BD a columnas del Kanban
const COLUMN_MAP = {
    'nuevo': 'todo',
    'asignado': 'todo',
    'en_proceso': 'progress',
    'escalado': 'progress',
    'resuelto': 'review',
    'cerrado': 'done'
};

const PRIO_MAP = {
    'crítica': 'critical',
    'alta': 'high',
    'media': 'medium',
    'baja': 'low'
};

// ============================================
// HELPERS DE API Y RENDER
// ============================================
async function apiFetch(path, options = {}) {
    const headers = {
        'Authorization': `Bearer ${state.authToken}`,
        ...(options.headers || {})
    };
    if (options.body && typeof options.body !== 'string') {
        headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(options.body);
    }
    const res = await fetch(`${API}${path}`, { ...options, headers });
    if (res.status === 401) {
        localStorage.removeItem('token');
        sessionStorage.removeItem('token');
        window.location.href = 'login.html';
        throw new Error('No autorizado');
    }
    if (!res.ok) {
        // Extraer el detalle legible que envía el backend (p.ej. límite diario)
        let msg = `HTTP ${res.status}`;
        try {
            const err = await res.json();
            if (err.detail) msg = typeof err.detail === 'string' ? err.detail : JSON.stringify(err.detail);
        } catch (_) { /* respuesta sin JSON */ }
        throw new Error(msg);
    }
    return res.json();
}

const CAT_CLASS = {
    'Hardware': 'hardware',
    'Software': 'software',
    'Red': 'network',
    'Red/Internet': 'network',
    'Cuentas/Accesos': 'access',
    'Otros': 'network'
};

function catClass(cat) { return CAT_CLASS[cat] || 'network'; }

function prioClass(prio) {
    const p = (prio || '').toLowerCase();
    if (p === 'crítica' || p === 'critica') return 'critical';
    if (p === 'alta') return 'high';
    if (p === 'media') return 'medium';
    return 'low';
}

function statusClass(est) {
    const e = (est || '').toLowerCase();
    if (e === 'nuevo' || e === 'asignado') return 'nuevo';
    if (e === 'en_proceso' || e === 'escalado') return 'proceso';
    if (e === 'resuelto') return 'resuelto';
    return 'cerrado';
}

function initials(name) {
    return (name || '?').split(' ').map(w => w[0]).join('').substring(0, 2).toUpperCase();
}

function hueFor(name) {
    return ((name || 'U').charCodeAt(0) * 17) % 360;
}

function formatDate(iso) {
    if (!iso) return 'N/A';
    const d = new Date(iso);
    return d.toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmt(min) {
    if (min == null || isNaN(min)) return '—';
    if (min < 60) return `${min} min`;
    const h = Math.round(min / 60);
    return `${h} h`;
}

// ============================================
// INICIALIZACIÓN
// ============================================
document.addEventListener('DOMContentLoaded', async () => {
    if (!state.authToken) {
        window.location.href = 'login.html';
        return;
    }
    
    await loadUserData();
    initTheme();
    initNavigation();
    initKanban();
    initChat();
    initCoordinatorModules();
    initTicketDetail();
    // Listeners de los botones que antes usaban onclick inline (CSP estricta).
    const btnChatIA = document.getElementById('btnAbrirChatIA');
    if (btnChatIA) btnChatIA.addEventListener('click', () => document.getElementById('chatFab').click());
    document.querySelectorAll('.ai-prompt-card[data-prompt]').forEach(card => {
        card.addEventListener('click', () => enviarPromptSugerido(card.dataset.prompt));
    });
    await fetchTickets();
    setInterval(fetchTickets, 5000);
});

// ============================================
// CARGA DE DATOS DEL USUARIO
// ============================================
async function loadUserData() {
    try {
        const response = await fetch(`${API}/auth/me`, {
            headers: { 'Authorization': `Bearer ${state.authToken}` }
        });
        if (!response.ok) throw new Error('No autorizado');
        
        state.userData = await response.json();
        document.getElementById('userName').textContent = state.userData.nombre || state.userData.email;
        
        // Verificar que sea coordinador
        if (state.userData.role !== 'coordinador' && state.userData.role !== 'administrador') {
            // Redirigir según rol real
            const redirectMap = {
                'solicitante': 'dashboard-solicitante.html',
                'agente': 'dashboard-agente.html',
                'administrador': 'dashboard-admin.html'
            };
            window.location.href = redirectMap[state.userData.role] || 'login.html';
        }

        if (state.userData.role === 'administrador') {
            const btnAdmin = document.getElementById('adminReturnBtn');
            if (btnAdmin) btnAdmin.style.display = 'inline-flex';
            const roleBadge = document.getElementById('userRoleBadge');
            if (roleBadge) roleBadge.textContent = '👑 Administrador';
        }
    } catch (error) {
        console.error('Error cargando usuario:', error);
        window.location.href = 'login.html';
    }
}

// ============================================
// TEMA Y NAVEGACIÓN
// ============================================
function initTheme() {
    const toggle = document.getElementById('themeCheck');
    if (localStorage.getItem('theme') === 'night') {
        document.body.classList.add('night-mode');
        toggle.checked = true;
    }
    toggle.addEventListener('change', () => {
        document.body.classList.toggle('night-mode', toggle.checked);
        localStorage.setItem('theme', toggle.checked ? 'night' : 'day');
    });

    document.getElementById('logoutBtn').addEventListener('click', async () => {
        const t = localStorage.getItem('token') || sessionStorage.getItem('token');
        try { if (t) await fetch(`${API_BASE_URL}/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${t}` } }); } catch (_) {}
        localStorage.removeItem('token');
        sessionStorage.removeItem('token');
        window.location.href = 'login.html';
    });
}

function cerrarTodosLosMenus() {
    document.querySelectorAll('.dropdown-menu.open').forEach(m => m.classList.remove('open'));
}

function initNavigation() {
    const dropdowns = document.querySelectorAll('.nav-dropdown');
    // Botones de navegación directa: los principales y el badge de usuario (Mi Perfil)
    const navBtns = document.querySelectorAll('.nav-btn:not(.dropdown-toggle)[data-page], .user-badge-btn[data-page]');
    const dropdownItems = document.querySelectorAll('.dropdown-item[data-page]');

    // Toggle de cada menú desplegable (soporta varios dropdowns)
    dropdowns.forEach(dropdown => {
        const toggle = dropdown.querySelector('.dropdown-toggle');
        const menu = dropdown.querySelector('.dropdown-menu');
        if (!toggle || !menu) return;
        toggle.addEventListener('click', (e) => {
            e.stopPropagation();
            const yaAbierto = menu.classList.contains('open');
            cerrarTodosLosMenus();
            if (!yaAbierto) menu.classList.add('open');
        });
    });

    // Cerrar menús al hacer clic fuera
    document.addEventListener('click', cerrarTodosLosMenus);

    // Navegación por botones principales y badge de usuario
    navBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            navigateTo(btn.dataset.page);
            cerrarTodosLosMenus();
        });
    });

    // Navegación por items de los dropdowns
    dropdownItems.forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            navigateTo(item.dataset.page);
            cerrarTodosLosMenus();
        });
    });
}

function navigateTo(page) {
    // Actualizar estado
    state.currentPage = page;

    // Ocultar todas las páginas
    document.querySelectorAll('.page-content').forEach(el => {
        el.classList.remove('active');
    });

    // Mostrar la página seleccionada
    const targetPage = document.getElementById(`page-${page}`);
    if (targetPage) {
        targetPage.classList.add('active');
    }

    // Actualizar botón activo (botones directos + badge de usuario)
    document.querySelectorAll('.nav-btn:not(.dropdown-toggle)[data-page], .user-badge-btn[data-page]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.page === page);
    });

    // Resaltar cada dropdown si la página activa pertenece a su menú
    document.querySelectorAll('.nav-dropdown').forEach(dropdown => {
        const toggle = dropdown.querySelector('.dropdown-toggle');
        if (!toggle) return;
        const paginas = Array.from(dropdown.querySelectorAll('.dropdown-item[data-page]'))
            .map(i => i.dataset.page);
        toggle.classList.toggle('active', paginas.includes(page));
    });

    // Si es kanban, refrescar tickets
    if (page === 'kanban') {
        fetchTickets();
    }

    // Si es el perfil, cargar datos del coordinador
    if (page === 'mi-perfil') {
        renderPerfil();
    }

    // Cargar datos reales de la BD para cada módulo de coordinación
    const loaders = {
        'streamlit': loadEstadisticas,
        'reportes': loadReportes,
        'asignar': loadAsignacion,
        'supervisar': loadSupervisar,
        'sla': loadSLA
    };
    if (loaders[page]) loaders[page]();

    console.log(`Navegando a: ${page}`);
}

// ============================================
// KANBAN: Fetch y Render
// ============================================
let isDragging = false;
let dropZonesBound = false; // .column-body persisten: sus listeners se enlazan una sola vez
let mutando = 0;            // PATCHs en vuelo: pausa el polling para no pisar el optimista

function initKanban() {
    // Se inicializa después del render
}

async function fetchTickets() {
    if (isDragging || mutando > 0 || state.currentPage !== 'kanban') return;

    try {
        const res = await fetch(`${API}/tickets`, {
            headers: { 'Authorization': `Bearer ${state.authToken}` }
        });
        if (!res.ok) throw new Error('No autorizado');
        state.tickets = await res.json();
        renderBoard();
        updateCounts();
    } catch (e) {
        console.warn('Sync:', e.message);
    }
}

function renderBoard() {
    const cols = { todo: [], progress: [], review: [], done: [] };
    state.tickets.forEach(t => {
        const c = COLUMN_MAP[t.estado];
        if (c) cols[c].push(t);
    });

    Object.keys(cols).forEach(col => {
        const container = document.getElementById(`col-${col}`);
        if (container) {
            container.innerHTML = cols[col].map(t => createCardHTML(t)).join('');
        }
    });

    initDragDrop();
    bindInfoButtons();
}

function mapPriority(prio) {
    return PRIO_MAP[prio?.toLowerCase()] || 'low';
}

function createCardHTML(t) {
    const init = (t.agente || 'U').split(' ').map(w => w[0]).join('').substring(0, 2);
    const hue = ((t.agente || 'U').charCodeAt(0) * 17) % 360;

    const catMap = {
        'Hardware': 'hardware',
        'Software': 'software',
        'Red': 'network',
        'Red/Internet': 'network',
        'Cuentas/Accesos': 'access',
        'Otros': 'network'
    };

    return `
        <div class="kanban-card" draggable="true" data-id="${t.id_solicitud}" data-col="${COLUMN_MAP[t.estado]}">
            <div class="card-priority-bar priority-${mapPriority(t.prio_nivel)}"></div>
            <button class="card-info-btn" data-id="${t.id_solicitud}" title="Ver todos los detalles del ticket">
                <i class="fas fa-info-circle"></i>
            </button>
            <div class="card-title">${esc(t.asunto)}</div>
            <div class="card-meta">
                <span class="card-id">#${t.id_solicitud}</span>
                <div class="card-tags">
                    <span class="tag tag-${catMap[t.cat_nombre] || 'network'}">${esc(t.cat_nombre) || 'General'}</span>
                </div>
            </div>
            <div class="card-assignee">
                <div class="assignee-avatar" style="background:hsl(${hue},60%,40%)">${init}</div>
                <span class="assignee-name">${esc(t.agente) || 'Sin asignar'}</span>
            </div>
            <div class="card-date">📅 ${new Date(t.fecha_creacion).toLocaleDateString('es-ES')}</div>
        </div>
    `;
}

function updateCounts() {
    const counts = { todo: 0, progress: 0, review: 0, done: 0 };
    state.tickets.forEach(t => {
        const colKey = COLUMN_MAP[t.estado];
        if (colKey) counts[colKey]++;
    });
    Object.keys(counts).forEach(colKey => {
        const el = document.getElementById(`count-${colKey}`);
        if (el) el.textContent = counts[colKey];
    });
}

// ============================================
// KANBAN: Drag & Drop
// ============================================
let dragged = null;

function initDragDrop() {
    document.querySelectorAll('.kanban-card').forEach(c => {
        c.addEventListener('dragstart', e => {
            isDragging = true;
            dragged = c;
            setTimeout(() => c.classList.add('dragging'), 0);
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', c.dataset.id);
        });
        c.addEventListener('dragend', () => {
            isDragging = false;
            if (dragged) {
                dragged.classList.remove('dragging');
                dragged = null;
            }
            document.querySelectorAll('.kanban-column').forEach(col => col.classList.remove('drag-over'));
            document.querySelectorAll('.drop-placeholder').forEach(ph => ph.remove());
        });
    });

    // Los .column-body NO se recrean en cada render: enlazar sus listeners una
    // sola vez para no acumularlos (causa de la lentitud progresiva del drag).
    if (dropZonesBound) return;
    dropZonesBound = true;

    document.querySelectorAll('.column-body').forEach(body => {
        body.addEventListener('dragover', e => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            const column = body.closest('.kanban-column');
            column.classList.add('drag-over');

            let ph = body.querySelector('.drop-placeholder');
            if (!ph) {
                ph = document.createElement('div');
                ph.className = 'drop-placeholder';
                body.appendChild(ph);
            }
            const afterElement = getAfterElement(body, e.clientY);
            if (afterElement) {
                body.insertBefore(ph, afterElement);
            } else {
                body.appendChild(ph);
            }
        });

        body.addEventListener('dragleave', e => {
            if (!body.contains(e.relatedTarget)) {
                body.closest('.kanban-column').classList.remove('drag-over');
                const ph = body.querySelector('.drop-placeholder');
                if (ph) ph.remove();
            }
        });

        body.addEventListener('drop', async e => {
            e.preventDefault();
            const column = body.closest('.kanban-column');
            column.classList.remove('drag-over');
            const ph = body.querySelector('.drop-placeholder');
            if (!dragged) { if (ph) ph.remove(); return; }

            // Referencias locales estables: el evento nativo 'dragend' se dispara
            // justo después de 'drop' y pone dragged = null. Capturamos el elemento
            // y su id ANTES de cualquier await.
            const el = dragged;
            const ticketId = el.dataset.id;
            const newColKey = body.id.replace('col-', '');
            dragged = null;

            // Columna 'Archivado': no es un estado más del tablero, dispara el
            // flujo de archivo (confirmación obligatoria; estado terminal).
            if (newColKey === 'archived') {
                if (ph) ph.remove();
                el.style.opacity = '1';
                el.classList.remove('dragging');
                await manejarArchivo(ticketId);
                return;
            }

            // 'Por Hacer' agrupa dos estados: 'nuevo' (sin agente) y 'asignado'
            // (con agente). Se elige según si el ticket tiene agente asignado.
            let newStatus;
            if (newColKey === 'todo') {
                const ticket = state.tickets.find(t => t.id_solicitud == ticketId);
                newStatus = (ticket && ticket.id_agente_asignado) ? 'asignado' : 'nuevo';
            } else {
                newStatus = Object.keys(COLUMN_MAP).find(k => COLUMN_MAP[k] === newColKey);
            }

            // Columna "Completados" (estado 'cerrado'): la tarjeta se queda YA en
            // Completados mientras se pide el comentario. Si el agente cancela o no
            // escribe nada, se devuelve a su columna (renderBoard).
            if (newColKey === 'done') {
                const tDone = state.tickets.find(t => t.id_solicitud == ticketId);
                if (tDone && tDone.estado !== 'cerrado') {
                    el.style.opacity = '1';
                    el.classList.remove('dragging');
                    if (ph) ph.remove();
                    body.appendChild(el);
                    el.dataset.col = 'done';

                    let solucion = null;
                    if (!window.KanbanSolucion) {
                        console.error('kanban-solucion.js no está cargado');
                    } else {
                        mutando++;
                        try {
                            const r = await window.KanbanSolucion.pedir(tDone);
                            if (!r) {
                                renderBoard(); // cancela -> devuelve a su columna
                                return;
                            }
                            solucion = r.solucion;
                        } finally {
                            mutando--;
                        }
                    }

                    try {
                        await updateTicketStatus(ticketId, newStatus, solucion);
                    } catch (error) {
                        console.error('Error al actualizar estado:', error);
                    }
                    return;
                }
                // Si ya estaba cerrado: reordenar dentro de Completados (flujo normal).
            }

            // Flujo normal (resto de columnas / reordenar): mueve optimista y PATCH.
            el.style.opacity = '1';
            el.classList.remove('dragging');
            if (ph && ph.parentNode === body) { body.insertBefore(el, ph); ph.remove(); } else { body.appendChild(el); }
            el.dataset.col = newColKey;

            if (newStatus) {
                try {
                    await updateTicketStatus(ticketId, newStatus, null);
                } catch (error) {
                    console.error('Error al actualizar estado:', error);
                }
            }
        });
    });
}

function getAfterElement(container, y) {
    const draggableElements = [...container.querySelectorAll('.kanban-card:not(.dragging)')];
    return draggableElements.reduce((closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = y - box.top - box.height / 2;
        if (offset < 0 && offset > closest.offset) {
            return { offset: offset, element: child };
        } else {
            return closest;
        }
    }, { offset: Number.NEGATIVE_INFINITY }).element;
}

async function updateTicketStatus(id, newStatus, solucion) {
    const idx = state.tickets.findIndex(t => t.id_solicitud == id);
    const estadoPrevio = idx !== -1 ? state.tickets[idx].estado : null;
    // Optimista: aplica el cambio en el estado local de inmediato.
    if (idx !== -1) {
        state.tickets[idx].estado = newStatus;
        state.tickets[idx].fecha_actualizacion = new Date().toISOString();
        if (solucion) state.tickets[idx].solucion = solucion;
    }
    updateCounts();
    mutando++;
    try {
        const body = { estado: newStatus };
        if (solucion) body.solucion = solucion;
        const response = await fetch(`${API}/tickets/${id}`, {
            method: 'PATCH',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${state.authToken}`
            },
            body: JSON.stringify(body)
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        // Sin re-render: el DOM ya se movió en el drop; el polling reconcilia.
        // (Excepción: archivar debe quitar la tarjeta del tablero.)
        if (newStatus === 'archivado') renderBoard();
    } catch (error) {
        console.error('Update failed', error);
        if (idx !== -1 && estadoPrevio) state.tickets[idx].estado = estadoPrevio;
        renderBoard(); // deshace el movimiento optimista
        throw error;
    } finally {
        mutando--;
    }
}

// ============================================
// KANBAN: Archivar (migración 004, modal en js/kanban-archive.js)
// ============================================
async function manejarArchivo(ticketId) {
    if (!window.KanbanArchivo) {
        console.error('kanban-archive.js no está cargado');
        renderBoard();
        return;
    }
    const ticket = state.tickets.find(t => t.id_solicitud == ticketId);
    if (!ticket) return;

    // Solo se archiva un ticket ya completado (lo valida también el backend).
    if (ticket.estado !== 'resuelto' && ticket.estado !== 'cerrado') {
        await KanbanArchivo.avisoNoArchivable(ticket.estado);
        renderBoard(); // la tarjeta vuelve a su columna
        return;
    }

    const confirmado = await KanbanArchivo.confirmar(ticket);
    if (!confirmado) {
        renderBoard(); // cancelado: la tarjeta vuelve a su columna
        return;
    }

    // Al confirmar: el PATCH deja el ticket en 'archivado' (terminal). El
    // tablero lo oculta (COLUMN_MAP no lo mapea) y el listado del backend
    // deja de devolverlo en el siguiente refresco.
    await updateTicketStatus(ticketId, 'archivado');
}

// ============================================
// CHAT IA: Inicialización y Lógica
// ============================================
function initChat() {
    const chatInput = document.getElementById('chatInput');
    const chatSendBtn = document.getElementById('chatSendBtn');
    const attachBtn = document.getElementById('attachBtn');
    const chatFab = document.getElementById('chatFab');
    const chatPanel = document.getElementById('chatPanel');
    const chatClose = document.getElementById('chatClose');

    if (!chatInput || !chatSendBtn) {
        console.error(' Elementos del chat no encontrados');
        return;
    }

    // Este dashboard maneja su propio chat IA (el widget compartido solo añade Chat Global)
    window.__chatIaPropia = true;

    chatFab.addEventListener('click', () => {
        const isOpen = chatPanel.classList.toggle('open');
        chatFab.classList.toggle('open', isOpen);
        if (isOpen) chatInput.focus();
    });

    chatClose.addEventListener('click', () => {
        chatPanel.classList.remove('open');
        chatFab.classList.remove('open');
    });

    chatSendBtn.addEventListener('click', sendChatMessage);

    chatInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendChatMessage();
        }
    });

    chatInput.addEventListener('input', function () {
        this.style.height = 'auto';
        this.style.height = Math.min(this.scrollHeight, 80) + 'px';
    });

    if (attachBtn) {
        attachBtn.addEventListener('click', openCardSelector);
    }

    const cardSelectorClose = document.getElementById('cardSelectorClose');
    const cardSelectorSearch = document.getElementById('cardSelectorSearch');
    if (cardSelectorClose) {
        cardSelectorClose.addEventListener('click', closeCardSelector);
    }
    if (cardSelectorSearch) {
        cardSelectorSearch.addEventListener('input', filterCardSelector);
    }
}

// Traduce el error de /api/chat a un texto útil: 422 (validación de guardrails)
// y 502 (IA sin respuesta) devuelven `detail`, y Pydantic lo manda como lista.
function detalleErrorChat(payload, status) {
    const d = payload && payload.detail;
    if (typeof d === 'string' && d.trim()) return d;
    if (Array.isArray(d) && d.length) {
        const primero = d[0] || {};
        const campo = Array.isArray(primero.loc) ? primero.loc[primero.loc.length - 1] : '';
        // Pydantic responde en inglés: se traducen los casos del contrato del chat
        // para que el usuario sepa qué corregir.
        if (campo === 'mensaje' && primero.type === 'string_too_long') {
            return 'El mensaje es demasiado largo (máximo 4000 caracteres).';
        }
        if (campo === 'mensaje' && primero.type === 'string_too_short') {
            return 'El mensaje no puede estar vacío.';
        }
        if (campo === 'role') {
            return 'El historial solo admite mensajes de usuario y asistente.';
        }
        if (campo === 'historial' && primero.type === 'too_long') {
            return 'El historial tiene demasiados mensajes (máximo 20).';
        }
        if (campo) return `Dato no válido en "${campo}": ${primero.msg || 'revisa el mensaje'}`;
        return primero.msg || 'La petición no es válida.';
    }
    return `HTTP ${status}`;
}

async function sendChatMessage() {
    // Si la tab activa es Chat Global, el widget compartido (chat-global.js) maneja el envío
    if (window.ChatGlobal && window.ChatGlobal.activo()) { window.ChatGlobal.enviarDesdeInput(); return; }

    const chatInput = document.getElementById('chatInput');
    const mensaje = chatInput.value.trim();
    if (!mensaje) return;

    addChatMessage(mensaje, 'user');
    chatInput.value = '';
    chatInput.style.height = 'auto';

    // Si hay ticket adjunto, el backend inyectará el contexto completo
    // (ticket + solicitante + análisis IA) a partir del ticket_id
    const payload = {
        mensaje: mensaje,
        // El modelo lo decide el servidor (configuracion_ia / DEFAULT_MODEL).
        historial: state.chatHistory.slice(-10)
    };
    if (state.attachedTicket) {
        payload.ticket_id = state.attachedTicket.id_solicitud;
    }

    state.chatHistory.push({ role: 'user', content: mensaje });

    // Typing propio de esta petición: se puede seguir enviando mensajes
    // mientras la IA responde la anterior (sin bloquear el input).
    const typing = document.createElement('div');
    typing.className = 'typing-indicator';
    typing.innerHTML = '<span></span><span></span><span></span>';
    const chatMessages = document.getElementById('chatMessages');
    chatMessages.appendChild(typing);
    chatMessages.scrollTop = chatMessages.scrollHeight;

    try {
        const response = await fetch(`${API}/chat`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${state.authToken}`
            },
            body: JSON.stringify(payload)
        });


        if (response.status === 401) {
            localStorage.removeItem('token');
            sessionStorage.removeItem('token');
            window.location.href = 'login.html';
            return;
        }

        typing.remove();

        if (!response.ok) {
            const err = await response.json().catch(() => null);
            throw new Error(detalleErrorChat(err, response.status));
        }

        const data = await response.json();
        const respuesta = data.respuesta || 'No recibí respuesta del modelo.';

        const botMsg = addChatMessage(respuesta, 'bot');

        // Si el usuario no está viendo la pestaña IA (panel cerrado u otra tab),
        // la respuesta cuenta como pendiente y aviva el botón del chat.
        const _panel = document.getElementById('chatPanel');
        const _viendoIA = _panel && _panel.classList.contains('open')
            && window.ChatGlobal && window.ChatGlobal.tab() === 'ia';
        if (!_viendoIA && window.ChatGlobal && window.ChatGlobal.nuevaIA) {
            window.ChatGlobal.nuevaIA();
        }

        if (data.tokens || data.modelo) {
            const meta = document.createElement('div');
            meta.className = 'msg-meta';
            meta.textContent = `${data.modelo || 'IA'} • ${data.tokens?.tokens_generados || '?'} tokens • ${data.tokens?.tiempo_total_ms || '?'}ms`;
            botMsg.appendChild(meta);
        }

        state.chatHistory.push({ role: 'assistant', content: respuesta });

        if (state.attachedTicket) {
            state.attachedTicket = null;
        }

    } catch (error) {
        typing.remove();
        const detalle = error.message || 'error desconocido';
        // Solo sugerir revisar servicios cuando el fallo es de red/servidor.
        const pista = /^(HTTP 5|Failed to fetch|NetworkError|Load failed)/i.test(detalle)
            ? ' Verifica que el backend y n8n estén corriendo.'
            : '';
        addChatMessage(`❌ Error de la IA: ${detalle}${pista}`, 'system');
        console.error('Chat error:', error);
    } finally {
        chatInput.focus();
    }
}

function addChatMessage(text, type) {
    const container = document.getElementById('chatMessages');
    const msg = document.createElement('div');
    msg.className = `chat-msg ${type}`;
    // Solo la IA (bot) devuelve Markdown; se renderiza con el parser seguro.
    // Los mensajes de usuario/sistema van como texto plano.
    if (type === 'bot' && window.mdLigero) {
        msg.innerHTML = window.mdLigero(text);
    } else {
        msg.textContent = text;
    }
    container.appendChild(msg);
    container.scrollTop = container.scrollHeight;
    return msg;
}

function showTyping() {
    const container = document.getElementById('chatMessages');
    const typing = document.createElement('div');
    typing.className = 'typing-indicator';
    typing.id = 'typingIndicator';
    typing.innerHTML = '<span></span><span></span><span></span>';
    container.appendChild(typing);
    container.scrollTop = container.scrollHeight;
}

function hideTyping() {
    const el = document.getElementById('typingIndicator');
    if (el) el.remove();
}

// ============================================
// CARD SELECTOR
// ============================================
function openCardSelector() {
    const overlay = document.getElementById('cardSelectorOverlay');
    overlay.classList.add('open');
    renderCardSelectorList(state.tickets);
    document.getElementById('cardSelectorSearch').value = '';
    document.getElementById('cardSelectorSearch').focus();
}

function closeCardSelector() {
    document.getElementById('cardSelectorOverlay').classList.remove('open');
}

function filterCardSelector(e) {
    const query = e.target.value.toLowerCase();
    const filtered = state.tickets.filter(t =>
        t.asunto.toLowerCase().includes(query) ||
        String(t.id_solicitud).includes(query)
    );
    renderCardSelectorList(filtered);
}

function renderCardSelectorList(tickets) {
    const list = document.getElementById('cardSelectorList');
    if (tickets.length === 0) {
        list.innerHTML = '<div style="color:var(--text-placeholder);text-align:center;padding:20px;">No se encontraron tickets</div>';
        return;
    }

    list.innerHTML = tickets.map(t => `
        <div class="selector-card-item" data-id="${t.id_solicitud}">
            <div class="sci-title">#${t.id_solicitud} - ${esc(t.asunto)}</div>
            <div class="sci-meta">
                <span class="sci-priority" style="background:rgba(255,255,255,0.2);color:var(--text-dark);">${esc(t.prio_nivel) || 'N/A'}</span>
                <span>${esc(t.estado) || 'N/A'}</span>
            </div>
        </div>
    `).join('');

    list.querySelectorAll('.selector-card-item').forEach(item => {
        item.addEventListener('click', () => {
            const ticketId = parseInt(item.dataset.id);
            const ticket = state.tickets.find(t => t.id_solicitud === ticketId);
            if (ticket) {
                state.attachedTicket = ticket;
                addChatMessage(`Ticket #${ticket.id_solicitud} adjuntado. La IA recibirá el contexto completo (ticket, solicitante y análisis IA).`, 'system');
            }
            closeCardSelector();
        });
    });
}

// ============================================
// MÓDULOS DE COORDINACIÓN
// (Reportes, Asignación, Permisos, SLA, RAG)
// ============================================
function initCoordinatorModules() {
    // --- Reportes ---
    const btnPDF = document.getElementById('btnExportPDF');
    const btnCSV = document.getElementById('btnExportCSV');
    if (btnPDF) btnPDF.addEventListener('click', exportarReportePDF);
    if (btnCSV) btnCSV.addEventListener('click', exportarReporteCSV);

    // Fechas por defecto: últimos 30 días (dinámicas, sin valores estáticos)
    const fd = document.getElementById('repFechaDesde');
    const fh = document.getElementById('repFechaHasta');
    if (fd && fh) {
        const hoy = new Date();
        const desde = new Date(hoy.getTime() - 29 * 86400000);
        fd.value = desde.toISOString().slice(0, 10);
        fh.value = hoy.toISOString().slice(0, 10);
    }
    ['repCategoria', 'repPrioridad', 'repEstado', 'repFechaDesde', 'repFechaHasta'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', loadReportes);
    });

    // --- Asignación ---
    const btnAuto = document.getElementById('btnAutoAsignarIA');
    if (btnAuto) btnAuto.addEventListener('click', autoAsignarIA);

    // Delegación para asignar tickets desde la cola
    const asigQueue = document.getElementById('asigQueueBody');
    if (asigQueue) {
        asigQueue.addEventListener('click', async (e) => {
            const btn = e.target.closest('.btn-mini-save');
            if (!btn) return;
            const row = btn.closest('tr');
            const ticketId = row.getAttribute('data-ticket-id');
            const select = row.querySelector('.glass-select-mini');
            const agenteId = select ? select.value : null;
            if (!ticketId || !agenteId) {
                mostrarToast(' Selecciona un agente para asignar el ticket');
                return;
            }
            await asignarTicket(ticketId, agenteId);
        });
    }

    // --- Permisos ---
    const btnPermisos = document.getElementById('btnGuardarPermisos');
    if (btnPermisos) btnPermisos.addEventListener('click', guardarPermisos);

    // --- SLA ---
    const btnSLA = document.getElementById('btnGuardarSLA');
    if (btnSLA) btnSLA.addEventListener('click', guardarSLA);

    // --- RAG ---
    const btnRAG = document.getElementById('btnBuscarRAG');
    const ragInput = document.getElementById('ragSearchInput');
    if (btnRAG) btnRAG.addEventListener('click', buscarRAG);
    if (ragInput) {
        ragInput.addEventListener('keydown', e => {
            if (e.key === 'Enter') buscarRAG();
        });
    }
    const btnIndexarRAG = document.getElementById('btnIndexarRAG');
    if (btnIndexarRAG) btnIndexarRAG.addEventListener('click', indexarTicketsRAG);
    const btnAnalizarRAG = document.getElementById('btnAnalizarRAG');
    if (btnAnalizarRAG) btnAnalizarRAG.addEventListener('click', analizarRAG);
}

async function indexarTicketsRAG() {
    const btn = document.getElementById('btnIndexarRAG');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-ring"></span> Indexando...';
    }
    try {
        const r = await apiFetch('/coordinator/rag/indexar', { method: 'POST' });
        if (r.sin_trabajo) {
            mostrarToast('Todos los tickets resueltos ya están indexados');
        } else {
            mostrarToast(`Indexados ${r.indexados} ticket(s) con ${r.modelo}` +
                (r.errores ? ` · ${r.errores} error(es)` : ''));
        }
    } catch (e) {
        mostrarToast(`Error al indexar: ${esc(e.message)}`);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-database"></i> Indexar tickets';
        }
    }
}

async function obtenerTicketsFiltrados() {
    // Consulta real al backend con los filtros actuales
    const q = new URLSearchParams({
        categoria: document.getElementById('repCategoria')?.value || 'todas',
        prioridad: document.getElementById('repPrioridad')?.value || 'todas',
        estado: document.getElementById('repEstado')?.value || 'todos',
    });
    const fd = document.getElementById('repFechaDesde')?.value;
    const fh = document.getElementById('repFechaHasta')?.value;
    if (fd) q.set('fecha_desde', fd);
    if (fh) q.set('fecha_hasta', fh);
    const tickets = await apiFetch(`/coordinator/reportes?${q.toString()}`);
    state.reportes = tickets;
    return tickets;
}

async function exportarReporteCSV() {
    let tickets;
    try {
        tickets = await obtenerTicketsFiltrados();
    } catch (e) {
        mostrarToast(` Error al obtener reporte: ${esc(e.message)}`);
        return;
    }
    if (tickets.length === 0) {
        mostrarToast(' No hay tickets que coincidan con los filtros');
        return;
    }

    const headers = ['ID', 'Asunto', 'Categoria', 'Prioridad', 'Estado', 'Agente', 'Fecha Creacion'];
    const rows = tickets.map(t => [
        t.id_solicitud,
        `"${(t.asunto || '').replace(/"/g, '""')}"`,
        t.categoria || t.cat_nombre || '',
        t.prioridad || t.prio_nivel || '',
        t.estado || '',
        t.agente || 'Sin asignar',
        t.fecha_creacion ? new Date(t.fecha_creacion).toLocaleDateString('es-ES') : ''
    ]);

    const csv = [headers.join(';'), ...rows.map(r => r.join(';'))].join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `reporte_tickets_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);

    mostrarToast(`📊 Reporte CSV exportado (${tickets.length} tickets)`);
}

async function exportarReportePDF() {
    let tickets;
    try {
        tickets = await obtenerTicketsFiltrados();
    } catch (e) {
        mostrarToast(` Error al obtener reporte: ${esc(e.message)}`);
        return;
    }
    if (tickets.length === 0) {
        mostrarToast(' No hay tickets que coincidan con los filtros');
        return;
    }

    const filas = tickets.map(t => `
        <tr>
            <td>${t.id_solicitud}</td>
            <td>${esc(t.asunto) || ''}</td>
            <td>${esc(t.categoria) || esc(t.cat_nombre) || ''}</td>
            <td>${esc(t.prioridad) || esc(t.prio_nivel) || ''}</td>
            <td>${esc(t.estado) || ''}</td>
            <td>${esc(t.agente) || 'Sin asignar'}</td>
            <td>${t.fecha_creacion ? new Date(t.fecha_creacion).toLocaleDateString('es-ES') : ''}</td>
        </tr>
    `).join('');

    const coordinador = state.userData?.nombre || 'Coordinador';
    const w = window.open('', '_blank');
    if (!w) {
        mostrarToast(' El navegador bloqueó la ventana de impresión');
        return;
    }

    w.document.write(`
        <html>
        <head>
            <title>Reporte HelpDesk IT</title>
            <style>
                body { font-family: 'Segoe UI', Arial, sans-serif; padding: 24px; color: #1a1a2e; }
                h1 { color: #11425e; margin-bottom: 4px; }
                p.meta { color: #666; font-size: 12px; }
                table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 12px; }
                th, td { border: 1px solid #ccc; padding: 6px 8px; text-align: left; }
                th { background: #e8f4fb; }
            </style>
        </head>
        <body>
            <h1>Reporte de Tickets — HelpDesk IT</h1>
            <p class="meta">Generado: ${new Date().toLocaleString('es-ES')} • Coordinador: ${esc(coordinador)} • Total: ${tickets.length} tickets</p>
            <table>
                <thead>
                    <tr><th>ID</th><th>Asunto</th><th>Categoría</th><th>Prioridad</th><th>Estado</th><th>Agente</th><th>Fecha</th></tr>
                </thead>
                <tbody>${filas}</tbody>
            </table>
        </body>
        </html>
    `);
    w.document.close();
    w.focus();
    // Se imprime desde el opener (script externo 'self') para no necesitar script inline.
    setTimeout(() => { try { w.print(); } catch (e) {} }, 300);

    mostrarToast(`Generando PDF (${tickets.length} tickets)...`);
}

// ============================================
// ESTADÍSTICAS / KPIs (Streamlit)
// ============================================
async function loadEstadisticas() {
    const kpiGrid = document.querySelector('#page-streamlit .kpi-grid');
    const catBody = document.getElementById('chartCategoriasBody');
    const agBody = document.getElementById('chartAgentesBody');
    try {
        const data = await apiFetch('/coordinator/estadisticas');
        renderEstadisticas(data, kpiGrid, catBody, agBody);
    } catch (e) {
        console.error('Error cargando estadísticas:', e);
        if (kpiGrid) kpiGrid.innerHTML = `<div style="color:var(--text-placeholder);text-align:center;padding:20px;">Error: ${esc(e.message)}</div>`;
    }
}

function renderEstadisticas(d, kpiGrid, catBody, agBody) {
    const k = d.kpis || {};
    const sla = k.cumplimiento_sla != null ? `${k.cumplimiento_sla}%` : '—';
    const tme = k.tiempo_medio_solucion_min != null ? fmt(k.tiempo_medio_solucion_min) : '—';
    const agentes = `${k.agentes_activos} / ${k.agentes_totales}`;

    if (kpiGrid) {
        kpiGrid.innerHTML = `
            <div class="kpi-card">
                <div class="kpi-icon blue"><i class="fas fa-ticket-alt"></i></div>
                <div class="kpi-content">
                    <span class="kpi-label">Tickets Totales Mes</span>
                    <span class="kpi-value">${k.total_tickets_mes ?? 0}</span>
                    <span class="kpi-trend neutral"><i class="fas fa-chart-line"></i> ${k.tickets_activos ?? 0} activos ahora</span>
                </div>
            </div>
            <div class="kpi-card">
                <div class="kpi-icon green"><i class="fas fa-shield-alt"></i></div>
                <div class="kpi-content">
                    <span class="kpi-label">Cumplimiento de SLA</span>
                    <span class="kpi-value">${sla}</span>
                    <span class="kpi-trend neutral"><i class="fas fa-info-circle"></i> Resueltos dentro del plazo</span>
                </div>
            </div>
            <div class="kpi-card">
                <div class="kpi-icon yellow"><i class="fas fa-stopwatch"></i></div>
                <div class="kpi-content">
                    <span class="kpi-label">Tiempo Medio Solución</span>
                    <span class="kpi-value">${tme}</span>
                    <span class="kpi-trend neutral"><i class="fas fa-clock"></i> Tickets resueltos</span>
                </div>
            </div>
            <div class="kpi-card">
                <div class="kpi-icon purple"><i class="fas fa-user-check"></i></div>
                <div class="kpi-content">
                    <span class="kpi-label">Agentes Activos</span>
                    <span class="kpi-value">${agentes}</span>
                    <span class="kpi-trend neutral"><i class="fas fa-users"></i> Personal de soporte</span>
                </div>
            </div>
        `;
    }

    if (catBody) {
        const cats = d.categorias || [];
        if (cats.length === 0) {
            catBody.innerHTML = '<div style="color:var(--text-placeholder);text-align:center;padding:20px;">Sin tickets en el último mes</div>';
        } else {
            const max = Math.max(...cats.map(c => c.total), 1);
            const colors = ['blue', 'orange', 'cyan', 'red', 'green'];
            catBody.innerHTML = cats.map((c, i) => `
                <div class="bar-chart-row">
                    <span class="bar-label">${esc(c.categoria)}</span>
                    <div class="bar-track"><div class="bar-fill ${colors[i % colors.length]}" style="width: ${(c.total / max * 100).toFixed(0)}%;"></div></div>
                    <span class="bar-value">${c.total}</span>
                </div>
            `).join('');
        }
    }

    if (agBody) {
        const ags = d.agentes_eficiencia || [];
        if (ags.length === 0) {
            agBody.innerHTML = '<div style="color:var(--text-placeholder);text-align:center;padding:20px;">Sin personal de soporte</div>';
        } else {
            agBody.innerHTML = ags.map(a => {
                const max = Math.max(a.carga_trabajo, 1);
                const pct = Math.round((a.carga_trabajo / max) * 100);
                return `
                <div class="agent-efficiency-row">
                    <div class="agent-avatar-mini" style="background: hsl(${hueFor(a.nombre)},60%,40%);">${initials(a.nombre)}</div>
                    <div class="agent-eff-info">
                        <div class="eff-top"><span>${esc(a.nombre)} (${esc(a.especialidad)})</span> <strong>${a.resueltos} resueltos</strong></div>
                        <div class="bar-track"><div class="bar-fill green" style="width: ${pct}%;"></div></div>
                    </div>
                </div>`;
            }).join('');
        }
    }
}

// ============================================
// REPORTES
// ============================================
async function loadReportes() {
    const body = document.getElementById('reportTableBody');
    const count = document.getElementById('repTotalCount');
    try {
        const tickets = await obtenerTicketsFiltrados();
        if (count) count.textContent = tickets.length;
        if (body) {
            if (tickets.length === 0) {
                body.innerHTML = '<tr><td colspan="7" style="color:var(--text-placeholder);text-align:center;padding:16px;">No hay tickets que coincidan con los filtros</td></tr>';
            } else {
                body.innerHTML = tickets.map(t => `
                    <tr>
                        <td><strong>#${t.id_solicitud}</strong></td>
                        <td>${esc(t.asunto) || ''}</td>
                        <td><span class="tag tag-${catClass(t.categoria || t.cat_nombre)}">${esc(t.categoria) || esc(t.cat_nombre) || 'General'}</span></td>
                        <td><span class="priority-pill ${prioClass(t.prioridad || t.prio_nivel)}">${esc(t.prioridad) || esc(t.prio_nivel) || 'Baja'}</span></td>
                        <td><span class="status-pill ${statusClass(t.estado)}">${esc(t.estado)}</span></td>
                        <td>${esc(t.agente) || '<em>Sin asignar</em>'}</td>
                        <td>${formatDate(t.fecha_creacion)}</td>
                    </tr>
                `).join('');
            }
        }
    } catch (e) {
        console.error('Error cargando reportes:', e);
        if (body) body.innerHTML = '<tr><td colspan="7" style="color:var(--text-placeholder);text-align:center;padding:16px;">Error al cargar reportes</td></tr>';
    }
}

// ============================================
// ASIGNACIÓN DE TICKETS
// ============================================
async function loadAsignacion() {
    const grid = document.querySelector('#page-asignar .agent-workload-grid');
    const queue = document.getElementById('asigQueueBody');
    try {
        const data = await apiFetch('/coordinator/asignacion');
        renderAsignacion(data, grid, queue);
    } catch (e) {
        console.error('Error cargando asignación:', e);
        if (queue) queue.innerHTML = `<tr><td colspan="6" style="color:var(--text-placeholder);text-align:center;padding:16px;">Error: ${esc(e.message)}</td></tr>`;
    }
}

function renderAsignacion(d, grid, queue) {
    const agentes = d.agentes || [];
    const maxDiario = d.max_diario || 3;
    if (grid) {
        if (agentes.length === 0) {
            grid.innerHTML = '<div class="agent-card-glass"><div style="color:var(--text-placeholder);text-align:center;">Sin agentes de soporte</div></div>';
        } else {
            grid.innerHTML = agentes.map(a => {
                const capped = Math.min(a.carga_trabajo, 10);
                const pct = Math.round((capped / 10) * 100);
                const fill = pct >= 70 ? 'yellow' : (pct >= 45 ? 'orange' : 'green');
                const estado = a.estado === 'activo' ? 'online' : 'busy';
                const label = a.estado === 'activo' ? 'Disponible' : 'Ocupado';
                const alCupo = (a.asignados_hoy || 0) >= maxDiario;
                return `
                <div class="agent-card-glass">
                    <div class="agent-card-top">
                        <div class="agent-avatar" style="background: linear-gradient(135deg, hsl(${hueFor(a.nombre)},60%,40%), hsl(${hueFor(a.nombre)},60%,25%));">${initials(a.nombre)}</div>
                        <div class="agent-details">
                            <h4>${esc(a.nombre)}</h4>
                            <span class="agent-spec"><i class="fas fa-microchip"></i> ${esc(a.especialidad)}</span>
                        </div>
                        <span class="agent-status-badge ${estado}">${label}</span>
                    </div>
                    <div class="workload-bar-wrap">
                        <div class="workload-info"><span>Carga de Trabajo:</span> <strong>${a.carga_trabajo} ticket(s)</strong></div>
                        <div class="bar-track"><div class="bar-fill ${fill}" style="width: ${pct}%;"></div></div>
                        <div class="workload-info"><span>Asignados hoy:</span> <strong>${a.asignados_hoy || 0} / ${maxDiario}${alCupo ? ' — cupo diario completo' : ''}</strong></div>
                    </div>
                </div>`;
            }).join('');
        }
    }

    if (queue) {
        const pendientes = d.sin_asignar || [];
        if (pendientes.length === 0) {
            queue.innerHTML = '<tr><td colspan="6" style="color:var(--text-placeholder);text-align:center;padding:16px;">No hay tickets pendientes de asignación</td></tr>';
        } else {
            queue.innerHTML = pendientes.map(t => `
                <tr data-ticket-id="${t.id_solicitud}">
                    <td><strong>#${t.id_solicitud}</strong></td>
                    <td>${esc(t.asunto)}</td>
                    <td><span class="tag tag-${catClass(t.categoria)}">${esc(t.categoria)}</span></td>
                    <td><span class="priority-pill ${prioClass(t.prioridad)}">${esc(t.prioridad)}</span></td>
                    <td>${t.recomendacion ? `<span class="ai-badge-chip"><i class="fas fa-robot"></i> ${esc(t.recomendacion.nombre)} (${t.recomendacion.afinidad}% afinidad)</span>` : '<em>Sin sugerencia</em>'}</td>
                    <td>
                        <div class="assign-action-wrap">
                            <select class="glass-select-mini">
                                ${agentes.map(a => {
                                    const lleno = (a.asignados_hoy || 0) >= maxDiario;
                                    return `<option value="${a.id_usuario}" ${lleno ? 'disabled' : ''}>${esc(a.nombre)} (${a.asignados_hoy || 0}/${maxDiario} hoy)</option>`;
                                }).join('')}
                            </select>
                            <button class="btn-mini-save" title="Asignar agente"><i class="fas fa-check"></i></button>
                        </div>
                    </td>
                </tr>
            `).join('');
        }
    }
}

async function asignarTicket(ticketId, agenteId, silencioso = false) {
    try {
        const res = await apiFetch(`/coordinator/asignar/${ticketId}`, {
            method: 'POST',
            body: { agente_id: parseInt(agenteId, 10) }
        });
        if (!silencioso) mostrarToast(`Ticket #${ticketId} asignado correctamente`);
        loadAsignacion();
        fetchTickets();
        return res;
    } catch (e) {
        if (!silencioso) mostrarToast(`Error al asignar: ${esc(e.message)}`);
        throw e;
    }
}

async function autoAsignarIA() {
    try {
        const data = await apiFetch('/coordinator/asignacion');
        const pendientes = data.sin_asignar || [];
        if (pendientes.length === 0) {
            mostrarToast('No hay tickets pendientes por asignar');
            return;
        }
        let asignados = 0, omitidos = 0, ultimoError = '';
        for (const t of pendientes) {
            if (t.recomendacion && t.recomendacion.id_usuario) {
                try {
                    await asignarTicket(t.id_solicitud, t.recomendacion.id_usuario, true);
                    asignados++;
                } catch (err) {
                    omitidos++;
                    ultimoError = err.message;
                }
            }
        }
        if (asignados > 0) {
            mostrarToast(`La IA asignó ${asignados} ticket(s) automáticamente` +
                (omitidos ? ` · ${omitidos} omitido(s): ${ultimoError}` : ''));
        } else if (omitidos > 0) {
            mostrarToast(`Ningún ticket asignado (${omitidos} omitido(s)): ${ultimoError}`);
        }
    } catch (e) {
        mostrarToast(`Error en balanceo automático: ${esc(e.message)}`);
    }
}

// ============================================
// SUPERVISIÓN / PERMISOS
// ============================================
async function loadSupervisar() {
    const body = document.getElementById('supervisarBody');
    try {
        const agentes = await apiFetch('/coordinator/agentes');
        // Jerarquía: el coordinador solo gestiona agentes. El administrador ve
        // todo el personal de soporte, pero las filas que no son agentes quedan
        // en solo lectura para no alterar roles superiores desde esta pantalla.
        const esAdmin = state.userData?.role === 'administrador';
        const filas = esAdmin ? agentes : agentes.filter(a => a.rol === 'agente');
        if (body) {
            if (filas.length === 0) {
                body.innerHTML = '<tr><td colspan="7" style="color:var(--text-placeholder);text-align:center;padding:16px;">Sin agentes de soporte</td></tr>';
            } else {
                body.innerHTML = filas.map(a => {
                    const editable = a.rol === 'agente';
                    const attrs = editable ? '' : 'disabled title="Solo el administrador puede modificar este rol"';
                    return `
                    <tr data-agente-id="${a.id_usuario}" data-editable="${editable ? '1' : '0'}">
                        <td><strong>${esc(a.nombre)}</strong><br><small style="color:var(--text-placeholder);">${esc(a.rol)}</small></td>
                        <td>${esc(a.email)}</td>
                        <td>${esc(a.especialidad)}</td>
                        <td>${esc(a.nivel_jerarquia) || 'Técnico'}</td>
                        <td>
                            <label class="glass-switch">
                                <input type="checkbox" data-permiso="supervision" ${a.permisos_supervision ? 'checked' : ''} ${attrs}>
                                <span class="slider-switch"></span>
                            </label>
                        </td>
                        <td>
                            <label class="glass-switch">
                                <input type="checkbox" data-permiso="especiales" ${a.permisos_especiales ? 'checked' : ''} ${attrs}>
                                <span class="slider-switch"></span>
                            </label>
                        </td>
                        <td><span class="status-pill resuelto">${esc(a.estado)}</span></td>
                    </tr>
                `;
                }).join('');
            }
        }
    } catch (e) {
        console.error('Error cargando agentes:', e);
        if (body) body.innerHTML = `<tr><td colspan="7" style="color:var(--text-placeholder);text-align:center;padding:16px;">Error: ${esc(e.message)}</td></tr>`;
    }
}

async function guardarPermisos() {
    const rows = document.querySelectorAll('#supervisarBody tr[data-agente-id][data-editable="1"]');
    if (rows.length === 0) {
        mostrarToast('No hay agentes para guardar');
        return;
    }
    let guardados = 0;
    try {
        for (const row of rows) {
            const id = row.getAttribute('data-agente-id');
            const ps = !!row.querySelector('input[data-permiso="supervision"]')?.checked;
            const pe = !!row.querySelector('input[data-permiso="especiales"]')?.checked;
            await apiFetch(`/coordinator/agentes/${id}/permisos`, {
                method: 'POST',
                body: { permisos_supervision: ps, permisos_especiales: pe }
            });
            guardados++;
        }
        mostrarToast(`✅ Permisos de ${guardados} agente(s) guardados correctamente`);
    } catch (e) {
        mostrarToast(`❌ Error al guardar permisos: ${esc(e.message)}`);
    }
}

// ============================================
// SLAs
// ============================================
async function loadSLA() {
    try {
        const slaList = await apiFetch('/coordinator/sla');
        const cards = document.querySelectorAll('#page-sla .sla-card-item');
        cards.forEach((card, idx) => {
            const data = slaList[idx];
            if (!data) return;
            card.setAttribute('data-prio', data.id_prioridad);
            const inputs = card.querySelectorAll('input.glass-input-num');
            if (inputs[0]) inputs[0].value = data.tiempo_respuesta_min;
            if (inputs[1]) inputs[1].value = data.tiempo_solucion_min;
            const rules = card.querySelectorAll('input[type="checkbox"]');
            rules.forEach(cb => { cb.checked = !!data.activo; });
        });
    } catch (e) {
        console.error('Error cargando SLA:', e);
        mostrarToast(` Error al cargar SLA: ${esc(e.message)}`);
    }
}

async function guardarSLA() {
    const cards = document.querySelectorAll('#page-sla .sla-card-item');
    const items = [];
    cards.forEach(card => {
        const prio = parseInt(card.getAttribute('data-prio'), 10);
        if (!prio) return;
        const inputs = card.querySelectorAll('input.glass-input-num');
        const activo = !!card.querySelector('input[type="checkbox"]')?.checked;
        items.push({
            id_prioridad: prio,
            tiempo_respuesta_min: parseInt(inputs[0]?.value, 10) || 0,
            tiempo_solucion_min: parseInt(inputs[1]?.value, 10) || 0,
            activo: activo
        });
    });
    if (items.length === 0) {
        mostrarToast(' No hay políticas SLA para guardar');
        return;
    }
    try {
        await apiFetch('/coordinator/sla', {
            method: 'POST',
            body: { sla: items }
        });
        mostrarToast('⏱️ Políticas SLA guardadas correctamente');
    } catch (e) {
        mostrarToast(`❌ Error al guardar SLA: ${esc(e.message)}`);
    }
}

// ============================================
// RAG
// ============================================
async function buscarRAG() {
    const q = document.getElementById('ragSearchInput')?.value.trim();
    const list = document.getElementById('ragResultsList');
    if (!q) {
        mostrarToast(' Escribe una consulta para buscar en RAG');
        return;
    }
    if (list) list.innerHTML = '<div style="color:var(--text-placeholder);text-align:center;padding:20px;"><span class="spinner-ring"></span> Buscando...</div>';
    try {
        const results = await apiFetch(`/coordinator/rag?query=${encodeURIComponent(q)}`);
        renderRAG(results, list);
    } catch (e) {
        console.error('Error buscando RAG:', e);
        if (list) list.innerHTML = `<div style="color:var(--text-placeholder);text-align:center;padding:20px;">❌ Error: ${esc(e.message)}</div>`;
        mostrarToast(`❌ Error en RAG: ${esc(e.message)}`);
    }
}

function renderRAG(results, list) {
    if (!list) return;
    if (!results || results.length === 0) {
        list.innerHTML = '<div style="color:var(--text-placeholder);text-align:center;padding:20px;">No se encontraron soluciones similares</div>';
        return;
    }
    list.innerHTML = results.map(r => `
        <div class="rag-result-card">
            <div class="rag-result-top">
                <h4>Solución para: ${esc(r.asunto)}</h4>
                <span class="similarity-badge">${(r.similitud * 100).toFixed(1)}% Similitud</span>
            </div>
            <p><strong>Detalle del ticket:</strong> ${esc(r.descripcion)}</p>
            ${r.solucion ? `<p><strong>Solución aplicada:</strong> ${esc(r.solucion)}</p>` : ''}
            <p><strong>Estado:</strong> ${esc(r.estado)} • <strong>Categoría:</strong> ${esc(r.categoria)}</p>
            <span class="rag-meta-tag"><i class="fas fa-check-circle"></i> Ticket fuente: #${r.id_solicitud} • Atención: ${esc(r.agente)}</span>
        </div>
    `).join('');
}

// ============================================
// RAG: análisis profundo con IA del histórico
// ============================================
// Pide al backend que envíe al modelo la pregunta + las soluciones que bge-m3
// trae como más similares (las mismas tarjetas) y muestre sus conclusiones.
async function analizarRAG() {
    const q = document.getElementById('ragSearchInput')?.value.trim();
    const panel = document.getElementById('ragAnalisisPanel');
    const body = document.getElementById('ragAnalisisBody');
    const btn = document.getElementById('btnAnalizarRAG');
    if (!q) {
        mostrarToast('Escribe una consulta antes de pedir el análisis a la IA');
        return;
    }
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-ring"></span> Analizando...';
    }
    if (panel) panel.hidden = false;
    if (body) {
        body.innerHTML = '<div class="rag-analisis-loading"><span class="spinner-ring"></span> La IA está comparando las soluciones históricas más similares...</div>';
    }
    try {
        const r = await apiFetch('/coordinator/rag/analizar', {
            method: 'POST',
            body: { pregunta: q }
        });
        renderAnalisisRAG(r, body);
        // Inferencia terminada: lleva la vista al resultado y resáltalo
        enfocarAnalisisRAG(panel, body);
    } catch (e) {
        console.error('Error en el análisis RAG:', e);
        if (body) body.innerHTML = `<div class="rag-analisis-error">❌ ${esc(e.message)}</div>`;
        mostrarToast(`❌ Error en el análisis: ${esc(e.message)}`);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-robot"></i> Preguntar a la IA';
        }
    }
}

function renderAnalisisRAG(r, body) {
    if (!body) return;
    const meta = document.getElementById('ragAnalisisMeta');
    if (!r || r.sin_contexto) {
        body.innerHTML = `<div class="rag-analisis-empty">${esc((r && r.mensaje) || 'Sin contexto histórico suficiente para analizar.')}</div>`;
        if (meta) meta.textContent = 'Sin coincidencias';
        return;
    }
    if (meta) {
        meta.textContent = `${r.modelo || 'modelo local'} · ${r.tickets_analizados || 0} ticket(s) · ${r.tiempo_ms || 0} ms`;
    }
    const fuentes = (r.fuentes || []).map(f => `
        <span class="rag-fuente-chip" title="${esc(f.asunto)}">
            <i class="fas fa-ticket-alt"></i> #${esc(f.id_solicitud)} · ${(Number(f.similitud) * 100).toFixed(0)}%
        </span>`).join('');
    body.innerHTML = `
        <div class="rag-analisis-text">${window.mdLigero ? window.mdLigero(r.respuesta) : esc(r.respuesta).replace(/\n/g, '<br>')}</div>
        ${fuentes ? `<div class="rag-fuentes"><strong>Fuentes:</strong> ${fuentes}</div>` : ''}
    `;
}

// Tras la inferencia: desplaza la vista al panel de análisis y resalta la respuesta final
function enfocarAnalisisRAG(panel, body) {
    if (!panel) return;
    const respuesta = (body && body.querySelector('.rag-analisis-text')) || panel;
    // Esperar al pintado para que el scroll y el highlight apunten al contenido ya renderizado
    requestAnimationFrame(() => {
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        panel.scrollIntoView({
            behavior: reduceMotion ? 'auto' : 'smooth',
            block: 'start'
        });
        // Reiniciar la animación si se vuelve a analizar seguido
        respuesta.classList.remove('rag-analisis-highlight');
        // Forzar reflow para re-disparar la animación CSS
        void respuesta.offsetWidth;
        respuesta.classList.add('rag-analisis-highlight');
        respuesta.addEventListener('animationend', () => {
            respuesta.classList.remove('rag-analisis-highlight');
        }, { once: true });
    });
}

function enviarPromptSugerido(texto) {
    const chatPanel = document.getElementById('chatPanel');
    const chatFab = document.getElementById('chatFab');
    const chatInput = document.getElementById('chatInput');
    if (!chatPanel || !chatInput) return;

    chatPanel.classList.add('open');
    if (chatFab) chatFab.classList.add('open');
    chatInput.value = texto;
    chatInput.focus();
    sendChatMessage();
}

function renderPerfil() {
    if (!state.userData) return;
    const nombre = document.getElementById('profileNombre');
    const email = document.getElementById('profileEmail');
    if (nombre) nombre.textContent = state.userData.nombre || state.userData.email;
    if (email) email.textContent = state.userData.email || '';
}

function mostrarToast(msg) {
    let toast = document.getElementById('coordToast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'coordToast';
        toast.className = 'coord-toast';
        document.body.appendChild(toast);
    }
    toast.textContent = msg;
    toast.classList.add('show');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => toast.classList.remove('show'), 3200);
}

// ============================================
// DETALLE COMPLETO DEL TICKET (Botón "i")
// ============================================
function initTicketDetail() {
    const overlay = document.getElementById('ticketDetailOverlay');
    const closeBtn = document.getElementById('ticketDetailClose');
    if (!overlay) return;
    if (closeBtn) {
        closeBtn.addEventListener('click', () => overlay.classList.remove('open'));
    }
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) overlay.classList.remove('open');
    });
}

function bindInfoButtons() {
    document.querySelectorAll('.card-info-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            openTicketDetail(parseInt(btn.dataset.id));
        });
    });
}

async function openTicketDetail(ticketId) {
    const overlay = document.getElementById('ticketDetailOverlay');
    const body = document.getElementById('ticketDetailBody');
    document.getElementById('ticketDetailId').textContent = `#${ticketId}`;
    body.innerHTML = '<div class="detail-loading"><span class="spinner-ring"></span> Cargando detalles del ticket...</div>';
    overlay.classList.add('open');

    try {
        const res = await fetch(`${API}/tickets/${ticketId}`, {
            headers: { 'Authorization': `Bearer ${state.authToken}` }
        });
        if (res.status === 401) {
            localStorage.removeItem('token');
            sessionStorage.removeItem('token');
            window.location.href = 'login.html';
            return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        body.innerHTML = buildTicketDetailHTML(data);
        await cargarAdjuntosDetalle(data.adjuntos || [], body);
    } catch (err) {
        console.error('Error cargando detalle:', err);
        body.innerHTML = `<div class="detail-loading">❌ Error al cargar los detalles: ${esc(err.message)}</div>`;
    }
}

function buildTicketDetailHTML(d) {
    const t = d.ticket;
    const sol = d.solicitante;
    const ag = d.agente_asignado;
    const ia = d.analisis_ia;

    const fecha = (iso) => iso ? new Date(iso).toLocaleString('es-ES') : 'N/A';

    let html = `
        <div class="detail-section">
            <h4><i class="fas fa-circle-info" aria-hidden="true"></i> Información del Ticket</h4>
            <div class="detail-desc"><strong>${esc(t.asunto)}</strong></div>
            <div class="detail-desc">${esc(t.descripcion)}</div>
            <div class="detail-row"><span class="detail-key">Estado</span><span class="detail-val">${esc(t.estado)}</span></div>
            <div class="detail-row"><span class="detail-key">Categoría</span><span class="detail-val">${esc(t.categoria) || 'N/A'}</span></div>
            <div class="detail-row"><span class="detail-key">Prioridad</span><span class="detail-val">${esc(t.prioridad) || 'N/A'}</span></div>
            <div class="detail-row"><span class="detail-key">Creado</span><span class="detail-val">${fecha(t.fecha_creacion)}</span></div>
            <div class="detail-row"><span class="detail-key">Actualizado</span><span class="detail-val">${fecha(t.fecha_actualizacion)}</span></div>
        </div>

        ${t.solucion ? `
        <div class="detail-section">
            <h4><i class="fas fa-lightbulb" aria-hidden="true"></i> Solución</h4>
            <div class="detail-desc">${esc(t.solucion)}</div>
        </div>` : ''}

        <div class="detail-section">
            <h4><i class="fas fa-user" aria-hidden="true"></i> Solicitante</h4>
            ${sol ? `
            <div class="detail-row"><span class="detail-key">Nombre</span><span class="detail-val">${esc(sol.nombre)}</span></div>
            <div class="detail-row"><span class="detail-key">Email</span><span class="detail-val">${esc(sol.email)}</span></div>
            <div class="detail-row"><span class="detail-key">Área</span><span class="detail-val">${esc(sol.area) || 'N/A'}</span></div>
            <div class="detail-row"><span class="detail-key">Rol</span><span class="detail-val">${esc(sol.rol)}</span></div>
            <div class="detail-row"><span class="detail-key">Estado cuenta</span><span class="detail-val">${esc(sol.estado)}</span></div>
            <div class="detail-row"><span class="detail-key">Registrado</span><span class="detail-val">${fecha(sol.fecha_registro)}</span></div>
            <div class="detail-row"><span class="detail-key">Último acceso</span><span class="detail-val">${fecha(sol.fecha_ultimo_acceso)}</span></div>
            ` : '<div class="detail-row"><span class="detail-val">Sin datos del solicitante</span></div>'}
        </div>

        <div class="detail-section">
            <h4><i class="fas fa-user-gear" aria-hidden="true"></i> Agente Asignado</h4>
            ${ag ? `
            <div class="detail-row"><span class="detail-key">Nombre</span><span class="detail-val">${esc(ag.nombre)}</span></div>
            <div class="detail-row"><span class="detail-key">Email</span><span class="detail-val">${esc(ag.email)}</span></div>
            <div class="detail-row"><span class="detail-key">Especialidad</span><span class="detail-val">${esc(ag.especialidad) || 'N/A'}</span></div>
            <div class="detail-row"><span class="detail-key">Carga actual</span><span class="detail-val">${ag.carga_trabajo} ticket(s)</span></div>
            ` : '<div class="detail-row"><span class="detail-val">Sin asignar</span></div>'}
        </div>

        <div class="detail-section">
            <h4><i class="fas fa-robot" aria-hidden="true"></i> Análisis IA Local (Ollama)</h4>
            ${ia ? `
            <div class="detail-row"><span class="detail-key">Categoría IA</span><span class="detail-val">${esc(ia.categoria_ia) || 'N/A'}</span></div>
            <div class="detail-row"><span class="detail-key">Prioridad IA</span><span class="detail-val">${esc(ia.prioridad_ia) || 'N/A'}</span></div>
            <div class="detail-row"><span class="detail-key">Confianza</span><span class="detail-val">${ia.confianza != null ? (ia.confianza * 100).toFixed(1) + '%' : 'N/A'}</span></div>
            <div class="detail-row"><span class="detail-key">Modelo</span><span class="detail-val">${esc(ia.modelo_ia) || 'N/A'}</span></div>
            <div class="detail-row"><span class="detail-key">Tokens usados</span><span class="detail-val">${ia.tokens_usados != null ? ia.tokens_usados : 'N/A'}</span></div>
            <div class="detail-row"><span class="detail-key">Tiempo ejecución</span><span class="detail-val">${ia.tiempo_ejecucion_ms != null ? ia.tiempo_ejecucion_ms + ' ms' : 'N/A'}</span></div>
            <div class="detail-row"><span class="detail-key">Fecha análisis</span><span class="detail-val">${fecha(ia.fecha_clasificacion)}</span></div>
            <div class="detail-row"><span class="detail-key">Revisión manual</span><span class="detail-val">${ia.revision_manual ? 'Sí' : 'No'}</span></div>
            ${ia.comentario_revision ? `<div class="detail-row"><span class="detail-key">Comentario revisión</span><span class="detail-val">${esc(ia.comentario_revision)}</span></div>` : ''}
            ` : '<div class="detail-row"><span class="detail-val">La IA aún no ha analizado este ticket</span></div>'}
        </div>

        <div class="detail-section">
            <h4><i class="fas fa-paperclip" aria-hidden="true"></i> Adjuntos</h4>
            <div id="detailAdjuntos"></div>
        </div>
    `;

    if (d.historial && d.historial.length > 0) {
        html += `
        <div class="detail-section">
            <h4><i class="fas fa-history" aria-hidden="true"></i> Historial de Estados</h4>
            ${d.historial.map(h => `
                <div class="detail-row">
                    <span class="detail-key">${esc(h.estado_anterior) || '—'} <i class="fas fa-arrow-right detail-arrow" aria-hidden="true"></i> ${esc(h.estado_nuevo)}</span>
                    <span class="detail-val">${fecha(h.fecha)}</span>
                </div>
            `).join('')}
        </div>`;
    }

    return html;
}

// ============================================
// ADJUNTOS DEL DETALLE (miniaturas autenticadas)
// ============================================
const _adjuntoUrls = [];

function _limpiarAdjuntosUrls() {
    _adjuntoUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} });
    _adjuntoUrls.length = 0;
}

function _urlAdjunto(ruta) {
    const base = API.replace(/\/api\/?$/, '');
    return `${base}${ruta}`;
}

async function cargarAdjuntosDetalle(adjuntos, contenedor) {
    _limpiarAdjuntosUrls();
    const cont = contenedor ? contenedor.querySelector('#detailAdjuntos') : document.getElementById('detailAdjuntos');
    if (!cont) return;
    if (!adjuntos.length) {
        cont.innerHTML = '<div class="detail-row"><span class="detail-val">Sin adjuntos</span></div>';
        return;
    }
    adjuntos.forEach(a => {
        const item = document.createElement('div');
        item.className = 'detail-adjunto';

        const img = document.createElement('img');
        img.className = 'detail-adjunto-thumb';
        img.alt = a.nombre_archivo || 'Adjunto';
        img.loading = 'lazy';
        item.appendChild(img);

        const info = document.createElement('div');
        info.className = 'detail-adjunto-info';
        const nombre = document.createElement('span');
        nombre.className = 'detail-adjunto-nombre';
        nombre.textContent = a.nombre_archivo || 'adjunto';
        const meta = document.createElement('small');
        meta.className = 'detail-adjunto-meta';
        const peso = a.tamaño != null ? `${(a.tamaño / 1024).toFixed(0)} KB` : '';
        const fecha = a.fecha_subida ? new Date(a.fecha_subida).toLocaleString('es-ES') : '';
        meta.textContent = [peso, fecha].filter(Boolean).join(' · ');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'detail-adjunto-btn';
        btn.textContent = 'Descargar';
        btn.addEventListener('click', () => descargarAdjunto(a));
        info.append(nombre, meta, btn);
        item.appendChild(info);

        cont.appendChild(item);
        cargarMiniatura(a, img);
    });
}

async function cargarMiniatura(a, img) {
    try {
        const res = await fetch(_urlAdjunto(a.ruta), { headers: { 'Authorization': `Bearer ${state.authToken}` } });
        if (!res.ok) { img.remove(); return; }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        _adjuntoUrls.push(url);
        img.src = url;
    } catch (_) { img.remove(); }
}

async function descargarAdjunto(a) {
    try {
        const res = await fetch(_urlAdjunto(a.ruta), { headers: { 'Authorization': `Bearer ${state.authToken}` } });
        if (!res.ok) return;
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = a.nombre_archivo || 'adjunto';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (_) {}
}



// ████ █████ ████   ███   ████  ███   ████ █████ ████  █████  ███    
//█ ░░░░█░░░░░█░░░█ █ ░░█ █ ░░░░█ ░░█ █ ░░░░ ░█░░░█░░░█ █░░░░░█ ░░█   
// ███░░████░░████░░█████░ ███░░█████░ ███░░░ █░░░████░░████░░█████░  
//  ░░█ █░░░░ █░░░█ █░░░█░░ ░░█ █░░░█░░ ░░█   █░░ █░░█░ █░░░░ █░░░█░░ 
//████░░█████░████░░█░░░█░████░░█░░░█░████░░  █░░ █░░░█░█████░█░░░█░░ 
// ░░░░ ░░░░░░ ░░░░ ░░░  ░░░░░░ ░░░  ░░░░░░ ░  ░░  ░░  ░ ░░░░░ ░░  ░░ 
//  ░░░░  ░░░░░ ░░░░  ░   ░ ░░░░  ░   ░ ░░░░    ░   ░   ░ ░░░░░ ░   ░ 