import { useEffect, lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useAuthStore } from './core/stores/authStore'
import { captureErrorEvent } from './core/services/errorTelemetry'

// Structural shell — kept eager (needed on first paint for every session).
import MainLayout from './core/components/layout/MainLayout'
import ErrorBoundary from './core/components/common/ErrorBoundary'
import Login from './core/components/auth/Login'
import ProtectedRoute, { PermissionRoute } from './core/components/auth/ProtectedRoute'
import { useAdminAuthStore } from './modules/SuperAdmin/stores/adminAuthStore'
import GlobalDashboard from './pages/GlobalDashboard'
import GlobalPreloader from './core/components/common/GlobalPreloader'
import TenantGuard from './core/components/common/TenantGuard'

// Everything below is route-level code-split via React.lazy so a scanner opening
// one operational screen no longer downloads the SuperAdmin panel, dashboards,
// and every other module up front. Heavy deps (xlsx, recharts) ride along in
// their own chunks and load only with the page that uses them.

// Super Admin panel (never used by operators)
const AdminLogin = lazy(() => import('./modules/SuperAdmin/pages/AdminLogin'))
const AdminLayout = lazy(() => import('./modules/SuperAdmin/components/AdminLayout'))
const AdminDashboard = lazy(() => import('./modules/SuperAdmin/pages/AdminDashboard'))
const AdminSolicitudes = lazy(() => import('./modules/SuperAdmin/pages/AdminSolicitudes'))
const AdminTenants = lazy(() => import('./modules/SuperAdmin/pages/AdminTenants'))
const AdminTenantDetalle = lazy(() => import('./modules/SuperAdmin/pages/AdminTenantDetalle'))
const AdminNotificaciones = lazy(() => import('./modules/SuperAdmin/pages/AdminNotificaciones'))
const AdminAnalytics = lazy(() => import('./modules/SuperAdmin/pages/AdminAnalytics'))
const AdminErrores = lazy(() => import('./modules/SuperAdmin/pages/AdminErrores'))
const AdminSuscripciones = lazy(() => import('./modules/SuperAdmin/pages/AdminSuscripciones'))
const AdminSoporte = lazy(() => import('./modules/SuperAdmin/pages/AdminSoporte'))

// Landing / misc
const Landing = lazy(() => import('./pages/Landing'))
const NotFound = lazy(() => import('./pages/NotFound'))
const SoundTest = lazy(() => import('./pages/SoundTest'))
const Administracion = lazy(() => import('./pages/Administracion'))

// Dashboard Module (consolidated — pulls recharts)
const DashboardPage = lazy(() => import('./modules/Dashboard/pages/DashboardPage'))

// DropScan Module
const Escaneo = lazy(() => import('./modules/DropScan/pages/Escaneo'))
const Tarimas = lazy(() => import('./modules/DropScan/pages/Tarimas'))
const Reportes = lazy(() => import('./modules/DropScan/pages/Reportes'))
const Configuracion = lazy(() => import('./modules/DropScan/pages/Configuracion'))

// FEP + Devoluciones Module (pull xlsx)
const Folios = lazy(() => import('./modules/Fep/pages/Folios'))
const FolioDetalle = lazy(() => import('./modules/Fep/pages/FolioDetalle'))
const Entradas = lazy(() => import('./modules/Devoluciones/pages/Entradas'))
const EntradaDetalle = lazy(() => import('./modules/Devoluciones/pages/EntradaDetalle'))
const InventarioDevoluciones = lazy(() => import('./modules/Devoluciones/pages/Inventario'))
const Salidas = lazy(() => import('./modules/Devoluciones/pages/Salidas'))
const SalidaDetalle = lazy(() => import('./modules/Devoluciones/pages/SalidaDetalle'))

// Inventario Module
const InventarioRegistros = lazy(() => import('./modules/Inventario/pages/Registros'))
const InventarioEscaneo = lazy(() => import('./modules/Inventario/pages/Escaneo'))
const InventarioRastreo = lazy(() => import('./modules/Inventario/pages/Rastreo'))
const InventarioRastreoDetalle = lazy(() => import('./modules/Inventario/pages/RastreoDetalle'))

// Surtido Module
const SurtidoOrdenes = lazy(() => import('./modules/Surtido/pages/Ordenes'))
const SurtidoOrdenDetalle = lazy(() => import('./modules/Surtido/pages/OrdenDetalle'))
const SurtidoValidacion = lazy(() => import('./modules/Surtido/pages/Validacion'))
const SurtidoRegistros = lazy(() => import('./modules/Surtido/pages/Registros'))
const SurtidoProductividad = lazy(() => import('./modules/Surtido/pages/Productividad'))

// WMS Hub Module
const WMSHubConfiguracion = lazy(() => import('./modules/WmsHub/pages/Configuracion'))

// Anormalidades Module
const AnormRegistro = lazy(() => import('./modules/Anormalidades/pages/Registro'))
const AnormMejoras = lazy(() => import('./modules/Anormalidades/pages/Mejoras'))
const AnormConfiguracion = lazy(() => import('./modules/Anormalidades/pages/Configuracion'))

// Despacho Module
const DespachoOrdenes = lazy(() => import('./modules/Despacho/pages/Ordenes'))
const DespachoFolios = lazy(() => import('./modules/Despacho/pages/Folios'))
const DespachoFolioDetalle = lazy(() => import('./modules/Despacho/pages/FolioDetalle'))
const DespachoValidar = lazy(() => import('./modules/Despacho/pages/Validar'))
const OutboundReadyGate = lazy(() => import('./modules/WmsHub/components/OutboundReadyGate'))
const ValorAnadidoOrdenes = lazy(() => import('./modules/ValorAnadido/pages/Ordenes'))
const ValorAnadidoProductividad = lazy(() => import('./modules/ValorAnadido/pages/Productividad'))

// Recepcion Module
const RecepcionRecibir = lazy(() => import('./modules/Recepcion/pages/Recibir'))
const RecepcionDetalle = lazy(() => import('./modules/Recepcion/pages/RecepcionDetalle'))
const RecepcionEscanear = lazy(() => import('./modules/Recepcion/pages/Escanear'))

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Never retry 429 (rate-limit) or 4xx client errors — they won't resolve on retry.
      retry: (failureCount, error) => {
        const status = error?.response?.status
        if (status === 429 || (status >= 400 && status < 500)) return false
        return failureCount < 1
      },
      staleTime: 5 * 60 * 1000,
      gcTime: 35 * 60 * 1000,
      refetchOnWindowFocus: false,
    },
  },
})


function SmartRedirect() {
  return <GlobalDashboard />
}

function AdminProtectedRoute({ children }) {
  const { isAuthenticated: isAdminAuth } = useAdminAuthStore()
  const { isAuthenticated: isTenantAuth } = useAuthStore()
  // Tenant user trying to access admin panel → back to tenant app
  if (!isAdminAuth && isTenantAuth) return <Navigate to="/" replace />
  if (!isAdminAuth) return <Navigate to="/super-admin/login" replace />
  return children
}

function AppRoutes() {
  const { isAuthenticated, setTokenFromUrl } = useAuthStore()

  // Bootstrap auth from ?token= URL param (from subdomain SSO redirect)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const urlToken = params.get('token')
    if (urlToken && !isAuthenticated) {
      setTokenFromUrl(urlToken)
    }
  }, [isAuthenticated, setTokenFromUrl])

  useEffect(() => {
    function handleError(event) {
      captureErrorEvent({
        source: 'global',
        severity: 'critical',
        message: event.message || event.error?.message || 'Unhandled window error',
        stack: event.error?.stack,
        metadata: {
          filename: event.filename || null,
          lineno: event.lineno || null,
          colno: event.colno || null,
        },
      })
    }

    function handleRejection(event) {
      const reason = event.reason
      captureErrorEvent({
        source: 'global',
        severity: 'error',
        message: reason?.message || String(reason || 'Unhandled promise rejection'),
        stack: reason?.stack,
        metadata: {
          type: 'unhandledrejection',
        },
      })
    }

    window.addEventListener('error', handleError)
    window.addEventListener('unhandledrejection', handleRejection)
    return () => {
      window.removeEventListener('error', handleError)
      window.removeEventListener('unhandledrejection', handleRejection)
    }
  }, [])

  return (
    <Suspense fallback={<GlobalPreloader />}>
    <Routes>
      {/* PUBLIC ROUTES — No auth required, outside all protected layouts */}

      {/* Landing page */}
      <Route path="/landing" element={<Landing />} />
      <Route path="/sound-test" element={<SoundTest />} />

      {/* Super Admin Login — Completely public, no auth required */}
      <Route path="/super-admin/login" element={<AdminLogin />} />

      {/* Tenant Login — Redirects to dashboard if already authenticated as normal user */}
      <Route
        path="/login"
        element={isAuthenticated ? <Navigate to="/" replace /> : <Login />}
      />

      {/* SUPER ADMIN PANEL — Requires super_admin auth */}
      <Route
        path="/super-admin"
        element={<AdminProtectedRoute><AdminLayout /></AdminProtectedRoute>}
      >
        <Route index element={<ErrorBoundary><AdminDashboard /></ErrorBoundary>} />
        <Route path="solicitudes" element={<ErrorBoundary><AdminSolicitudes /></ErrorBoundary>} />
        <Route path="tenants" element={<ErrorBoundary><AdminTenants /></ErrorBoundary>} />
        <Route path="tenants/:id" element={<ErrorBoundary><AdminTenantDetalle /></ErrorBoundary>} />
        <Route path="notificaciones" element={<ErrorBoundary><AdminNotificaciones /></ErrorBoundary>} />
        <Route path="analytics" element={<ErrorBoundary><AdminAnalytics /></ErrorBoundary>} />
        <Route path="errores" element={<ErrorBoundary><AdminErrores /></ErrorBoundary>} />
        <Route path="suscripciones" element={<ErrorBoundary><AdminSuscripciones /></ErrorBoundary>} />
        <Route path="soporte" element={<ErrorBoundary><AdminSoporte /></ErrorBoundary>} />
      </Route>

      {/* TENANT APP — path="/" so this layout only activates for its own child routes,
          never for public routes like /landing or /super-admin/* */}
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <MainLayout />
          </ProtectedRoute>
        }
      >
        <Route index element={<ErrorBoundary><SmartRedirect /></ErrorBoundary>} />

        {/* Main Dashboard (consolidated) */}
        <Route path="dashboard" element={
          <ErrorBoundary><DashboardPage /></ErrorBoundary>
        } />

        {/* DropScan Module — dashboard moved to /dashboard?module=dropscan */}
        <Route path="dropscan" element={<Navigate to="/dashboard?module=dropscan" replace />} />
        <Route path="dropscan/escaneo" element={
          <PermissionRoute module="dropscan.escaneo"><ErrorBoundary><Escaneo /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="dropscan/tarimas" element={
          <PermissionRoute module="dropscan.tarimas"><ErrorBoundary><Tarimas /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="dropscan/historial" element={
          <Navigate to="/dropscan/tarimas" replace />
        } />
        <Route path="dropscan/reportes" element={
          <PermissionRoute module="dropscan.reportes"><ErrorBoundary><Reportes /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="dropscan/configuracion" element={
          <PermissionRoute module="dropscan.configuracion"><ErrorBoundary><Configuracion /></ErrorBoundary></PermissionRoute>
        } />

        {/* Inventory — future module, redirect to main for now */}
        <Route path="inventory/*" element={<Navigate to="/dropscan" replace />} />

        {/* FEP — embedded inside DropScan */}
        <Route path="dropscan/folios" element={
          <PermissionRoute module="fep.folios"><ErrorBoundary><Folios /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="dropscan/folios/:id" element={
          <PermissionRoute module="fep.folios"><ErrorBoundary><FolioDetalle /></ErrorBoundary></PermissionRoute>
        } />

        {/* WMS Hub — Sistema section */}
        <Route path="sistema/conexion" element={
          <PermissionRoute module="sistema.wms"><ErrorBoundary><WMSHubConfiguracion /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="wmshub" element={<Navigate to="/sistema/conexion" replace />} />

        {/* Devoluciones */}
        <Route path="devoluciones/entradas" element={
          <PermissionRoute module="devoluciones.entradas"><ErrorBoundary><Entradas /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="devoluciones/entradas/:id" element={
          <PermissionRoute module="devoluciones.entradas"><ErrorBoundary><EntradaDetalle /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="devoluciones/inventario" element={
          <PermissionRoute module="devoluciones.inventario"><ErrorBoundary><InventarioDevoluciones /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="devoluciones/salidas" element={
          <PermissionRoute module="devoluciones.salidas"><ErrorBoundary><Salidas /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="devoluciones/salidas/:id" element={
          <PermissionRoute module="devoluciones.salidas"><ErrorBoundary><SalidaDetalle /></ErrorBoundary></PermissionRoute>
        } />

        {/* Inventario Module */}
        <Route path="inventario" element={<Navigate to="/inventario/registros" replace />} />
        <Route path="inventario/registros" element={
          <PermissionRoute module="inventario.registros"><ErrorBoundary><InventarioRegistros /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="inventario/escaneo" element={
          <PermissionRoute module="inventario.escaneo"><ErrorBoundary><InventarioEscaneo /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="inventario/stock" element={<Navigate to="/inventario/registros" replace />} />
        <Route path="inventario/historial" element={<Navigate to="/inventario/registros" replace />} />
        <Route path="inventario/rastreo" element={
          <PermissionRoute module="inventario.rastreo"><ErrorBoundary><InventarioRastreo /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="inventario/rastreo/:folio" element={
          <PermissionRoute module="inventario.rastreo"><ErrorBoundary><InventarioRastreoDetalle /></ErrorBoundary></PermissionRoute>
        } />

        {/* Surtido Module */}
        <Route path="surtido" element={
          <PermissionRoute module="surtido.ordenes"><ErrorBoundary><SurtidoOrdenes /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="surtido/ordenes/:obc" element={
          <PermissionRoute module="surtido.ordenes"><ErrorBoundary><SurtidoOrdenDetalle /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="surtido/validacion" element={
          <PermissionRoute module="surtido.validacion"><ErrorBoundary><OutboundReadyGate><SurtidoValidacion /></OutboundReadyGate></ErrorBoundary></PermissionRoute>
        } />
        <Route path="surtido/registros" element={
          <PermissionRoute module="surtido.registros"><ErrorBoundary><SurtidoRegistros /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="surtido/productividad" element={
          <PermissionRoute module="surtido.productividad"><ErrorBoundary><SurtidoProductividad /></ErrorBoundary></PermissionRoute>
        } />
        {/* Valor Añadido (etiquetado): usa la misma hoja de salidas que Surtido y Despacho */}
        <Route path="valor-anadido" element={
          <PermissionRoute module="valor_anadido.ordenes"><ErrorBoundary><OutboundReadyGate><ValorAnadidoOrdenes /></OutboundReadyGate></ErrorBoundary></PermissionRoute>
        } />
        <Route path="valor-anadido/productividad" element={
          <PermissionRoute module="valor_anadido.productividad"><ErrorBoundary><ValorAnadidoProductividad /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="surtido/escaneo" element={<Navigate to="/surtido/validacion" replace />} />
        <Route path="surtido/historial" element={<Navigate to="/surtido/registros" replace />} />

        {/* Anormalidades Module */}
        <Route path="anormalidades/registro" element={
          <PermissionRoute module="anormalidades.registro"><ErrorBoundary><AnormRegistro /></ErrorBoundary></PermissionRoute>
        } />
        {/* Anormalidades dashboard moved to /dashboard?module=anormalidades */}
        <Route path="anormalidades/dashboard" element={<Navigate to="/dashboard?module=anormalidades" replace />} />
        <Route path="anormalidades/mejoras" element={
          <PermissionRoute module="anormalidades.mejoras"><ErrorBoundary><AnormMejoras /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="anormalidades/configuracion" element={
          <PermissionRoute module="anormalidades.configuracion"><ErrorBoundary><AnormConfiguracion /></ErrorBoundary></PermissionRoute>
        } />

        {/* Despacho Module */}
        <Route path="despacho/validar" element={
          <PermissionRoute module="despacho.validar"><ErrorBoundary><OutboundReadyGate><DespachoValidar /></OutboundReadyGate></ErrorBoundary></PermissionRoute>
        } />
        <Route path="despacho/ordenes" element={
          <PermissionRoute module="despacho.ordenes"><ErrorBoundary><DespachoOrdenes /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="despacho/folios" element={
          <PermissionRoute module="despacho.folios"><ErrorBoundary><DespachoFolios /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="despacho/folios/:id" element={
          <PermissionRoute module="despacho.folios"><ErrorBoundary><DespachoFolioDetalle /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="despacho" element={<Navigate to="/despacho/validar" replace />} />

        {/* Recepcion Module */}
        <Route path="recepcion/recibir" element={
          <PermissionRoute module="recepcion.recibir"><ErrorBoundary><RecepcionRecibir /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="recepcion/recibir/:id" element={
          <PermissionRoute module="recepcion.recibir"><ErrorBoundary><RecepcionDetalle /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="recepcion/recibir/:id/validar" element={<Navigate to="/recepcion/escanear" replace />} />
        <Route path="recepcion/escanear" element={
          <PermissionRoute module="recepcion.recibir"><ErrorBoundary><RecepcionEscanear /></ErrorBoundary></PermissionRoute>
        } />
        <Route path="recepcion" element={<Navigate to="/recepcion/recibir" replace />} />

        {/* Administration */}
        <Route path="admin" element={
          <PermissionRoute module="global.administracion"><ErrorBoundary><Administracion /></ErrorBoundary></PermissionRoute>
        } />
      </Route>

      {/* 404 — shown for any unmatched route, completely public */}
      <Route path="*" element={<NotFound />} />
    </Routes>
    </Suspense>
  )
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <TenantGuard>
          <AppRoutes />
          <GlobalPreloader />
        </TenantGuard>
      </BrowserRouter>
    </QueryClientProvider>
  )
}
