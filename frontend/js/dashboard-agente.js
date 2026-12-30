// dashboard-agente.js
const API = window.API_BASE_URL || 'http://localhost:8000/api';

function esc(v) {
    return String(v == null ? '' : v)
        .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const state = {
    tickets: [],
    lastSync: '1970-01-01T00:00:00Z',
    authToken: localStorage.getItem('token') || sessionStorage.getItem('token'),
    chatHistory: [],
    attachedTicket: null,
    isChatLoading: false,
    filtros: { texto: '', categoria: '', prioridad: '' }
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
// INICIALIZACIÓN
// ============================================
document.addEventListener('DOMContentLoaded', async () => {
    if (!state.authToken) {
        window.location.href = 'login.html';
        return;
    }

    try {
        const response = await fetch(`${API}/auth/me`, {
            headers: { 'Authorization': `Bearer ${state.authToken}` }
        });
        if (!response.ok) {
            throw new Error('Token inválido');
        }

        const userData = await response.json();
        state.userData = userData;
        
        // Verificar que el usuario tenga acceso al dashboard de agente
        if (userData.role !== 'agente' && userData.role !== 'coordinador' && userData.role !== 'administrador') {
            console.warn('Usuario sin permisos de agente, redirigiendo...');
            window.location.href = 'dashboard-solicitante.html';
            return;
        }

        if (userData.role === 'administrador') {
            const btnAdmin = document.getElementById('adminReturnBtn');
            if (btnAdmin) btnAdmin.style.display = 'inline-flex';
        }
    } catch (error) {
        console.error('Error de autenticación:', error);
        localStorage.removeItem('token');
        sessionStorage.removeItem('token');
        window.location.href = 'login.html';
        return;
    }
    
    initTheme();
    initKanban();
    initFiltros();
    initRag();
    initChat();
    initTicketDetail();
    fetchTickets();
    setInterval(fetchTickets, 5000);
});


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
        try { if (t) await fetch(`${API}/auth/logout`, { method: 'POST', headers: { Authorization: `Bearer ${t}` } }); } catch (_) {}
        localStorage.removeItem('token');
        sessionStorage.removeItem('token');
        window.location.href = 'login.html';
    });
}

// ============================================
// KANBAN: Fetch y Render
// ============================================
function initKanban() {
    // La lógica de drag & drop se inicializa después del render
}

async function fetchTickets() {
    // No re-renderizar mientras el usuario arrastra o hay un PATCH en vuelo
    // (evita pisar el movimiento optimista de la tarjeta).
    if (isDragging || mutando > 0) return;

    try {
        // FIX BUG #1: traer TODOS los tickets (sin "since").
        // Antes el delta reemplazaba la lista completa y vaciaba el tablero.
        const res = await fetch(`${API}/tickets`, {
            headers: { 'Authorization': `Bearer ${state.authToken}` }
        });
        if (!res.ok) throw new Error('No autorizado');
        let data = await res.json();

        // Defensa en cliente: un agente solo trabaja los tickets que el
        // coordinador le asignó (el backend ya filtra por rol).
        if (state.userData && state.userData.role === 'agente') {
            data = data.filter(t => t.id_agente_asignado === state.userData.user_id);
        }
        state.tickets = data;
        renderBoard();
        updateCounts();
        actualizarResumenFiltros();
    } catch (e) {
        console.warn('Sync:', e.message);
    }
}

function renderBoard() {
    const visibles = ticketsVisibles();
    const cols = { todo: [], progress: [], review: [], done: [] };
    visibles.forEach(t => {
        const c = COLUMN_MAP[t.estado];
        if (c) cols[c].push(t);
    });

    Object.keys(cols).forEach(col => {
        document.getElementById(`col-${col}`).innerHTML = cols[col].map(t => createCardHTML(t)).join('');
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
    // FIX BUG #2: acumular todos los estados que pertenecen a cada columna
    const counts = { todo: 0, progress: 0, review: 0, done: 0 };
    ticketsVisibles().forEach(t => {
        const colKey = COLUMN_MAP[t.estado];
        if (colKey) counts[colKey]++;
    });
    Object.keys(counts).forEach(colKey => {
        const el = document.getElementById(`count-${colKey}`);
        if (el) el.textContent = counts[colKey];
    });
}

// ============================================
// FILTROS / BÚSQUEDA DEL TABLERO
// ============================================
// Aplica los filtros sobre la lista real (state.tickets) sin mutarla, para que
// el polling de cada 5s pueda seguir refrescando datos y re-aplicar el filtro.
function ticketsVisibles() {
    const f = state.filtros;
    const texto = (f.texto || '').trim().toLowerCase();
    return state.tickets.filter(t => {
        if (f.categoria && (t.cat_nombre || '') !== f.categoria) return false;
        if (f.prioridad && (t.prio_nivel || '').toLowerCase() !== f.prioridad) return false;
        if (texto) {
            const heno = `${t.asunto || ''} #${t.id_solicitud}`.toLowerCase();
            if (!heno.includes(texto)) return false;
        }
        return true;
    });
}

function initFiltros() {
    const inputTexto = document.getElementById('filtroTexto');
    const selCat = document.getElementById('filtroCategoria');
    const selPrio = document.getElementById('filtroPrioridad');
    const btnLimpiar = document.getElementById('filtroLimpiar');

    function aplicar() {
        state.filtros.texto = inputTexto ? inputTexto.value : '';
        state.filtros.categoria = selCat ? selCat.value : '';
        state.filtros.prioridad = selPrio ? selPrio.value : '';
        renderBoard();
        updateCounts();
        actualizarResumenFiltros();
    }

    if (inputTexto) inputTexto.addEventListener('input', aplicar);
    if (selCat) selCat.addEventListener('change', aplicar);
    if (selPrio) selPrio.addEventListener('change', aplicar);
    if (btnLimpiar) {
        btnLimpiar.addEventListener('click', () => {
            if (inputTexto) inputTexto.value = '';
            if (selCat) selCat.value = '';
            if (selPrio) selPrio.value = '';
            aplicar();
        });
    }
}

function hayFiltrosActivos() {
    const f = state.filtros;
    return Boolean((f.texto && f.texto.trim()) || f.categoria || f.prioridad);
}

function actualizarResumenFiltros() {
    const resumen = document.getElementById('filtroResumen');
    const btnLimpiar = document.getElementById('filtroLimpiar');
    const activos = hayFiltrosActivos();
    if (btnLimpiar) btnLimpiar.hidden = !activos;
    if (!resumen) return;
    if (!activos) {
        resumen.textContent = '';
        return;
    }
    const n = ticketsVisibles().length;
    resumen.textContent = `${n} ticket${n === 1 ? '' : 's'} coincide${n === 1 ? '' : 'n'}`;
}

// ============================================
// KANBAN: Drag & Drop
// ============================================
let dragged = null;
let isDragging = false;
let dropZonesBound = false; // .column-body persisten: sus listeners se enlazan una sola vez
let mutando = 0;            // PATCHs en vuelo: pausa el polling para no pisar el optimista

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

            // 'Por Hacer' agrupa dos estados: 'nuevo' (sin agente, solo coordinador)
            // y 'asignado' (con agente). Se elige según si el ticket tiene agente.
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
// CHAT IA: Inicialización y Lógica (CORREGIDO)
// ============================================
function initChat() {
    const chatInput = document.getElementById('chatInput');
    const chatSendBtn = document.getElementById('chatSendBtn');
    const attachBtn = document.getElementById('attachBtn');       
    const chatFab = document.getElementById('chatFab');
    const chatPanel = document.getElementById('chatPanel');       
    const chatClose = document.getElementById('chatClose');       

    // Verificar que los elementos existan antes de agregar listeners
    if (!chatInput || !chatSendBtn) {
        console.error(' Elementos del chat no encontrados en el HTML');
        return;
    }

    // Este dashboard maneja su propio chat IA (el widget compartido solo añade Chat Global)
    window.__chatIaPropia = true;

    // ---- FAB: Abrir/Cerrar el panel ----
    if (chatFab && chatPanel) {
        chatFab.addEventListener('click', () => {
            const isOpen = chatPanel.classList.toggle('open');
            chatFab.classList.toggle('open', isOpen);
            if (isOpen) chatInput.focus();
        });
    }

    // ---- Botón cerrar del header ----
    if (chatClose && chatPanel) {
        chatClose.addEventListener('click', () => {
            chatPanel.classList.remove('open');
            chatFab.classList.remove('open');
        });
    }

    // ---- Enviar con botón ----
    chatSendBtn.addEventListener('click', sendChatMessage);

    // ---- Enviar con Enter (sin Shift) ----
    chatInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            sendChatMessage();
        }
    });

    // ---- Auto-resize del textarea ----
    chatInput.addEventListener('input', function () {
        this.style.height = 'auto';
        this.style.height = Math.min(this.scrollHeight, 80) + 'px';
    });

    // ---- Adjuntar ticket ----
    if (attachBtn) {
        attachBtn.addEventListener('click', openCardSelector);
    }

    // ---- Card selector ----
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

    // Agregar mensaje del usuario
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

    // Guardar en historial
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

        // Agregar respuesta del bot
        const botMsg = addChatMessage(respuesta, 'bot');

        // Si el usuario no está viendo la pestaña IA (panel cerrado u otra tab),
        // la respuesta cuenta como pendiente y aviva el botón del chat.
        const _panel = document.getElementById('chatPanel');
        const _viendoIA = _panel && _panel.classList.contains('open')
            && window.ChatGlobal && window.ChatGlobal.tab() === 'ia';
        if (!_viendoIA && window.ChatGlobal && window.ChatGlobal.nuevaIA) {
            window.ChatGlobal.nuevaIA();
        }

        // Agregar metadata si existe
        if (data.tokens || data.modelo) {
            const meta = document.createElement('div');
            meta.className = 'msg-meta';
            meta.textContent = `${data.modelo || 'IA'} • ${data.tokens?.tokens_generados || '?'} tokens • ${data.tokens?.tiempo_total_ms || '?'}ms`;
            botMsg.appendChild(meta);
        }

        // Guardar en historial
        state.chatHistory.push({ role: 'assistant', content: respuesta });

        // Limpiar ticket adjunto después de usarlo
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
// CARD SELECTOR: Adjuntar ticket al chat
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

    // Agregar evento click a cada item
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


// ============================================
// RAG: Base de conocimiento (búsqueda semántica + análisis con IA)
// ============================================
// Lee el histórico de soluciones validadas. Backend: GET /coordinator/rag y
// POST /coordinator/rag/analizar, habilitados para roles de soporte
// (_verify_support). El agente NO indexa (eso es tarea del coordinador).

function ragToast(msg) {
    let el = document.getElementById('ragToast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'ragToast';
        el.className = 'rag-toast';
        document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(ragToast._t);
    ragToast._t = setTimeout(() => el.classList.remove('show'), 3200);
}

async function ragFetch(path, options = {}) {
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
        let msg = `HTTP ${res.status}`;
        try {
            const err = await res.json();
            if (err.detail) msg = typeof err.detail === 'string' ? err.detail : JSON.stringify(err.detail);
        } catch (_) {}
        throw new Error(msg);
    }
    return res.json();
}

function initRag() {
    const overlay = document.getElementById('ragOverlay');
    const btnAbrir = document.getElementById('btnAbrirRag');
    const btnCerrar = document.getElementById('ragOverlayClose');
    const input = document.getElementById('ragSearchInput');
    const btnBuscar = document.getElementById('btnBuscarRAG');
    const btnAnalizar = document.getElementById('btnAnalizarRAG');

    if (btnAbrir && overlay) {
        btnAbrir.addEventListener('click', () => {
            overlay.classList.add('open');
            if (input) setTimeout(() => input.focus(), 50);
        });
    }
    function cerrar() { if (overlay) overlay.classList.remove('open'); }
    if (btnCerrar) btnCerrar.addEventListener('click', cerrar);
    if (overlay) {
        overlay.addEventListener('click', (e) => { if (e.target === overlay) cerrar(); });
    }
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && overlay && overlay.classList.contains('open')) cerrar();
    });

    if (btnBuscar) btnBuscar.addEventListener('click', buscarRAG);
    if (input) input.addEventListener('keydown', e => { if (e.key === 'Enter') buscarRAG(); });
    if (btnAnalizar) btnAnalizar.addEventListener('click', analizarRAG);
}

async function buscarRAG() {
    const q = document.getElementById('ragSearchInput')?.value.trim();
    const list = document.getElementById('ragResultsList');
    if (!q) { ragToast('Escribe una consulta para buscar en el histórico'); return; }
    if (list) list.innerHTML = '<div class="rag-placeholder"><span class="spinner-ring"></span> Buscando soluciones similares...</div>';
    try {
        const results = await ragFetch(`/coordinator/rag?query=${encodeURIComponent(q)}`);
        renderRAG(results, list);
    } catch (e) {
        console.error('Error buscando RAG:', e);
        if (list) list.innerHTML = `<div class="rag-placeholder">❌ ${esc(e.message)}</div>`;
        ragToast(`Error en la búsqueda: ${e.message}`);
    }
}

function renderRAG(results, list) {
    if (!list) return;
    if (!results || results.length === 0) {
        list.innerHTML = '<div class="rag-placeholder">No se encontraron soluciones similares en el histórico.</div>';
        return;
    }
    list.innerHTML = results.map(r => `
        <div class="rag-result-card">
            <div class="rag-result-top">
                <h4>Solución para: ${esc(r.asunto)}</h4>
                <span class="similarity-badge">${(Number(r.similitud) * 100).toFixed(1)}% Similitud</span>
            </div>
            <p><strong>Detalle del ticket:</strong> ${esc(r.descripcion)}</p>
            ${r.solucion ? `<p><strong>Solución aplicada:</strong> ${esc(r.solucion)}</p>` : ''}
            <p><strong>Estado:</strong> ${esc(r.estado)} • <strong>Categoría:</strong> ${esc(r.categoria)}</p>
            <span class="rag-meta-tag"><i class="fas fa-check-circle"></i> Ticket fuente: #${esc(r.id_solicitud)} • Atención: ${esc(r.agente)}</span>
        </div>
    `).join('');
}

async function analizarRAG() {
    const q = document.getElementById('ragSearchInput')?.value.trim();
    const panel = document.getElementById('ragAnalisisPanel');
    const body = document.getElementById('ragAnalisisBody');
    const btn = document.getElementById('btnAnalizarRAG');
    if (!q) { ragToast('Escribe una consulta antes de pedir el análisis a la IA'); return; }
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner-ring"></span> Analizando...';
    }
    if (panel) panel.hidden = false;
    if (body) {
        body.innerHTML = '<div class="rag-analisis-loading"><span class="spinner-ring"></span> La IA está comparando las soluciones históricas más similares...</div>';
    }
    try {
        const r = await ragFetch('/coordinator/rag/analizar', {
            method: 'POST',
            body: { pregunta: q }
        });
        renderAnalisisRAG(r, body);
        enfocarAnalisisRAG(panel, body);
    } catch (e) {
        console.error('Error en el análisis RAG:', e);
        if (body) body.innerHTML = `<div class="rag-analisis-error">❌ ${esc(e.message)}</div>`;
        ragToast(`Error en el análisis: ${e.message}`);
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
    requestAnimationFrame(() => {
        const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        panel.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
        respuesta.classList.remove('rag-analisis-highlight');
        void respuesta.offsetWidth; // reflow para re-disparar la animación
        respuesta.classList.add('rag-analisis-highlight');
        respuesta.addEventListener('animationend', () => {
            respuesta.classList.remove('rag-analisis-highlight');
        }, { once: true });
    });
}



// ████ █████ ████   ███   ████  ███   ████ █████ ████  █████  ███    
//█ ░░░░█░░░░░█░░░█ █ ░░█ █ ░░░░█ ░░█ █ ░░░░ ░█░░░█░░░█ █░░░░░█ ░░█   
// ███░░████░░████░░█████░ ███░░█████░ ███░░░ █░░░████░░████░░█████░  
//  ░░█ █░░░░ █░░░█ █░░░█░░ ░░█ █░░░█░░ ░░█   █░░ █░░█░ █░░░░ █░░░█░░ 
//████░░█████░████░░█░░░█░████░░█░░░█░████░░  █░░ █░░░█░█████░█░░░█░░ 
// ░░░░ ░░░░░░ ░░░░ ░░░  ░░░░░░ ░░░  ░░░░░░ ░  ░░  ░░  ░ ░░░░░ ░░  ░░ 
//  ░░░░  ░░░░░ ░░░░  ░   ░ ░░░░  ░   ░ ░░░░    ░   ░   ░ ░░░░░ ░   ░ 