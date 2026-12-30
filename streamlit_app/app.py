# streamlit_app/app.py
# SHelpDesk — Módulo Streamlit: Coordinador (estadísticas) + Administrador (control total)
from datetime import datetime, timezone
import pyotp
import streamlit as st
from passlib.context import CryptContext

import db
import theme
from views import estadisticas, admin

pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
# Hash señuelo para igualar el coste de bcrypt cuando el correo no existe.
_DUMMY_HASH = pwd_context.hash("shelpdesk-dummy-password-not-valid")

LOGIN_MAX_FALLOS = 5
LOGIN_BLOQUEO_MIN = 15

st.set_page_config(
    page_title="SHelpDesk Analytics",
    page_icon="assets/logohelpdesk.png",
    layout="wide",
    initial_sidebar_state="expanded",
)

st.session_state.setdefault("night_mode", False)
st.session_state.setdefault("autenticado", False)
st.session_state.setdefault("usuario", None)
st.session_state.setdefault("token_version", None)
st.session_state.setdefault("mfa_intentos", 0)

st.markdown(theme.get_css(), unsafe_allow_html=True)

ROLES_PERMITIDOS = ("coordinador", "administrador")


# ============================================================
# LOGIN
# ============================================================
def _ahora_aware(dt):
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


def _degradar_admins_vencidos():
    """Degrada admins temporales vencidos y revoca sus sesiones (token_version)."""
    try:
        db.execute("""
            UPDATE usuarios
            SET rol = rol_anterior, rol_anterior = NULL, admin_temporal_hasta = NULL,
                token_version = token_version + 1
            WHERE rol = 'administrador' AND rol_anterior IS NOT NULL
              AND admin_temporal_hasta IS NOT NULL AND admin_temporal_hasta < NOW()
        """)
    except Exception:
        pass


def _cerrar_sesion():
    st.session_state.autenticado = False
    st.session_state.usuario = None
    st.session_state.token_version = None
    st.session_state.mfa_intentos = 0


def _usuario_publico(u: dict) -> dict:
    claves = ("id_usuario", "nombre", "email", "rol", "estado", "area",
              "especialidad", "nivel_jerarquia", "nivel_acceso")
    return {k: u.get(k) for k in claves}


def _validar_sesion_activa():
    """Revalida la sesión de Streamlit contra la BD en cada rerun.

    Impide que una cuenta desactivada, degradada, con contraseña restablecida
    o con admin temporal vencido siga usando una sesión cacheada."""
    if not st.session_state.get("autenticado"):
        return
    u_guardado = st.session_state.get("usuario") or {}
    uid = u_guardado.get("id_usuario")
    if not uid:
        _cerrar_sesion()
        return
    try:
        rows = db.query(db.SQL_USUARIO_POR_ID, (uid,))
    except Exception:
        _cerrar_sesion()
        return
    if not rows:
        _cerrar_sesion()
        return
    u = rows[0]
    if (u["estado"] != "activo" or u.get("debe_cambiar_password")
            or int(u.get("token_version") or 0) != int(st.session_state.get("token_version") or 0)):
        _cerrar_sesion()
        return
    if (u["rol"] == "administrador" and u.get("admin_temporal_hasta")
            and _ahora_aware(u["admin_temporal_hasta"]) <= datetime.now(timezone.utc)):
        _degradar_admins_vencidos()
        _cerrar_sesion()
        return
    if u["rol"] not in ROLES_PERMITIDOS:
        _cerrar_sesion()
        return
    # Refresca el usuario cacheado con rol/estado reales de la BD.
    st.session_state.usuario = _usuario_publico(u)


def pantalla_login():
    col = st.columns([1, 1.2, 1])[1]
    with col:
        st.markdown("<div style='height:6vh'></div>", unsafe_allow_html=True)
        with st.container(border=True):
            c_img, c_txt = st.columns([1, 2])
            with c_img:
                st.image("assets/logohelpdesk.png", use_container_width=True)
            with c_txt:
                st.markdown(
                    "<h2 style='margin:0; color:#fff; text-shadow:var(--text-glow);'>"
                    "SHelpDesk Analytics</h2>"
                    "<p style='color:var(--footer-text); font-weight:600; margin:4px 0 0 0;'>"
                    "Acceso exclusivo: Coordinador y Administrador</p>",
                    unsafe_allow_html=True,
                )
            email = st.text_input("Correo electrónico", placeholder="usuario@shelpdesk.com")
            clave = st.text_input("Contraseña", type="password", placeholder="••••••••")
            codigo_2fa = st.text_input(
                "Código 2FA (solo si tienes 2FA activo)",
                placeholder="123456", max_chars=10,
            )
            if st.button("Iniciar sesión", type="primary", use_container_width=True):
                if not email or not clave:
                    st.error("Ingresa tu correo y contraseña.")
                    return
                email_norm = email.strip().lower()
                rows = db.query(db.SQL_USUARIO_POR_EMAIL, (email_norm,))
                if not rows:
                    # Mismo coste de bcrypt que una cuenta real (anti-enumeración).
                    pwd_context.verify(clave, _DUMMY_HASH)
                    st.error("Credenciales incorrectas.")
                    return
                u = rows[0]
                bloqueado_hasta = _ahora_aware(u.get("bloqueado_hasta"))
                ahora = datetime.now(timezone.utc)
                if bloqueado_hasta is not None and bloqueado_hasta > ahora:
                    st.error("Credenciales incorrectas o cuenta bloqueada temporalmente.")
                    return
                # Bloqueo vencido: reiniciar contador para no rearmar el bloqueo
                # con un único fallo (evita bloqueo persistente inducido).
                if bloqueado_hasta is not None and bloqueado_hasta <= ahora:
                    db.execute(
                        "UPDATE usuarios SET intentos_fallidos = 0, bloqueado_hasta = NULL "
                        "WHERE id_usuario = %s", (u["id_usuario"],))
                    u["intentos_fallidos"] = 0
                    u["bloqueado_hasta"] = None
                if not pwd_context.verify(clave, u["contraseña"]):
                    db.execute(
                        """UPDATE usuarios
                           SET intentos_fallidos = intentos_fallidos + 1,
                               bloqueado_hasta = CASE
                                   WHEN intentos_fallidos + 1 >= %s
                                   THEN NOW() + (%s * interval '1 minute')
                                   ELSE bloqueado_hasta END
                           WHERE id_usuario = %s""",
                        (LOGIN_MAX_FALLOS, LOGIN_BLOQUEO_MIN, u["id_usuario"]),
                    )
                    st.error("Credenciales incorrectas.")
                    return
                if u["estado"] != "activo":
                    st.error("Credenciales incorrectas o cuenta inactiva.")
                    return
                # Segundo factor obligatorio si la cuenta lo tiene activado.
                if u.get("mfa_enabled") and u.get("mfa_secret"):
                    if int(st.session_state.get("mfa_intentos") or 0) >= 5:
                        st.error("Demasiados intentos de 2FA. Recarga la página e inténtalo más tarde.")
                        return
                    codigo = (codigo_2fa or "").strip()
                    if not codigo or not pyotp.TOTP(u["mfa_secret"]).verify(codigo, valid_window=1):
                        st.session_state.mfa_intentos = int(st.session_state.get("mfa_intentos") or 0) + 1
                        st.error("Código 2FA incorrecto o ausente.")
                        return
                # Promoción temporal de admin vencida: degradar antes de decidir.
                if (u["rol"] == "administrador" and u.get("admin_temporal_hasta")
                        and _ahora_aware(u["admin_temporal_hasta"]) <= ahora):
                    db.execute("""
                        UPDATE usuarios
                        SET rol = COALESCE(rol_anterior, rol), rol_anterior = NULL,
                            admin_temporal_hasta = NULL, token_version = token_version + 1
                        WHERE id_usuario = %s AND rol = 'administrador'
                    """, (u["id_usuario"],))
                    u["rol"] = u.get("rol_anterior") or u["rol"]
                    u["token_version"] = int(u.get("token_version") or 0) + 1
                if u["rol"] not in ROLES_PERMITIDOS:
                    st.error(f"Acceso denegado: el rol '{u['rol']}' no usa este panel.")
                    return
                if u.get("debe_cambiar_password"):
                    st.error("Debes cambiar la contraseña temporal en el portal web antes de usar este panel.")
                    return
                db.execute(
                    "UPDATE usuarios SET intentos_fallidos = 0, bloqueado_hasta = NULL, "
                    "fecha_ultimo_acceso = now() WHERE id_usuario = %s",
                    (u["id_usuario"],),
                )
                st.session_state.mfa_intentos = 0
                st.session_state.autenticado = True
                st.session_state.token_version = int(u.get("token_version") or 0)
                st.session_state.usuario = _usuario_publico(u)
                st.rerun()


# ============================================================
# APP AUTENTICADA
# ============================================================
def app_principal():
    u = st.session_state.usuario

    with st.sidebar:
        st.image("assets/logohelpdesk.png", use_container_width=True)
        esc = (lambda v: (str(v or '')
                          .replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
                          .replace('"', '&quot;').replace("'", '&#39;')))
        st.markdown(
            f"""
<div style="background: var(--glass-bg-strong); border:2px solid var(--glass-border);
     border-radius:14px; padding:12px 14px; margin-bottom:6px;">
    <p style="margin:0; font-weight:700; font-size:0.95rem; color:var(--text-dark) !important;">{esc(u['nombre'])}</p>
    <p style="margin:2px 0 0 0; font-size:0.78rem; color:var(--text-placeholder) !important;">{esc(u['email'])}</p>
    <p style="margin:6px 0 0 0; font-size:0.75rem; color:var(--text-dark) !important;"><b>Rol:</b> {esc(u['rol'].capitalize())}</p>
</div>""",
            unsafe_allow_html=True,
        )

        botones = st.columns(2)
        with botones[0]:
            if st.button("Noche" if not st.session_state.night_mode else "Día",
                         use_container_width=True):
                theme.toggle_night_mode()
                st.rerun()
        with botones[1]:
            if st.button("Salir", use_container_width=True):
                _cerrar_sesion()
                st.rerun()

        st.divider()
        # El Centro de Control (herramientas de administración) es exclusivo del
        # administrador; el coordinador solo ve el Dashboard de Estadísticas. La
        # gestión de n8n quedó en el panel web del administrador.
        opciones = (["Dashboard de Estadísticas", "Centro de Control"]
                    if u["rol"] == "administrador"
                    else ["Dashboard de Estadísticas"])
        vista = st.radio("Navegación", opciones, label_visibility="collapsed")

        st.divider()
        st.caption("Streamlit :8501 · Docker shelpdeskmicrosoft")

    if vista == "Centro de Control":
        admin.render()
    else:
        estadisticas.render()


_degradar_admins_vencidos()
if st.session_state.get("autenticado"):
    _validar_sesion_activa()
if st.session_state.autenticado:
    app_principal()
else:
    pantalla_login()









# ████ █████ ████   ███   ████  ███   ████ █████ ████  █████  ███    
#█ ░░░░█░░░░░█░░░█ █ ░░█ █ ░░░░█ ░░█ █ ░░░░ ░█░░░█░░░█ █░░░░░█ ░░█   
# ███░░████░░████░░█████░ ███░░█████░ ███░░░ █░░░████░░████░░█████░  
#  ░░█ █░░░░ █░░░█ █░░░█░░ ░░█ █░░░█░░ ░░█   █░░ █░░█░ █░░░░ █░░░█░░ 
#████░░█████░████░░█░░░█░████░░█░░░█░████░░  █░░ █░░░█░█████░█░░░█░░ 
# ░░░░ ░░░░░░ ░░░░ ░░░  ░░░░░░ ░░░  ░░░░░░ ░  ░░  ░░  ░ ░░░░░ ░░  ░░ 
#  ░░░░  ░░░░░ ░░░░  ░   ░ ░░░░  ░   ░ ░░░░    ░   ░   ░ ░░░░░ ░   ░ 