import type { ReactNode } from 'react'
import { Link, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { HOME_BY_ROLE, type Role } from './api'
import AppShell from './layout/AppShell'
import { useAuth } from './lib/auth'
import type { PositionSummary } from './lib/types'
import { Empty, ErrorState, Loading, useLoad } from './ui'

import AuthCallback from './pages/AuthCallback'
import Login from './pages/Login'

import Audit from './pages/hr/Audit'
import Team from './pages/hr/Team'
import CandidateRecord from './pages/hr/CandidateRecord'
import DataRequests from './pages/hr/DataRequests'
import Retention from './pages/hr/Retention'
import HrHome from './pages/hr/HrHome'
import Messages from './pages/hr/Messages'
import Pipeline from './pages/hr/Pipeline'
import PositionNew from './pages/hr/PositionNew'
import Positions from './pages/hr/Positions'
import FairnessPrivacy from './pages/hr/FairnessPrivacy'
import Ranking, { RankingIndex } from './pages/hr/Ranking'
import Upload from './pages/hr/Upload'
import Consent from './pages/hr/Consent'
import Progress from './pages/hr/Progress'
import Check from './pages/hr/Check'
import { BookIndex, BookRoute } from './pages/hr/Book'
import Evidence from './pages/hr/candidate/Evidence'
import Review from './pages/hr/candidate/Review'
import HiddenText from './pages/hr/candidate/HiddenText'
import Skills from './pages/hr/Skills'


import MyInterviews from './pages/interviewer/MyInterviews'
import Availability from './pages/interviewer/Availability'
import QuestionPack from './pages/interviewer/QuestionPack'
import Scorecard from './pages/interviewer/Scorecard'
import Summary from './pages/interviewer/Summary'

import Compare, { CompareIndex } from './pages/hm/Compare'
import Decisions from './pages/hm/Decisions'

import MgmtDashboard from './pages/mgmt/Dashboard'

/** Only signed-in users with one of the given roles may see the page. */
function RequireRole({ roles, admin, children }: { roles: Role[]; admin?: boolean; children: ReactNode }) {
  const { user } = useAuth()

  if (!user) return null
  if (!roles.includes(user.role) || (admin && !user.is_admin)) return <Navigate to={HOME_BY_ROLE[user.role]} replace />

  return <>{children}</>
}

function Protected() {
  const { user } = useAuth()
  const location = useLocation()

  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />

  return <AppShell />
}

function Home() {
  const { user } = useAuth()

  return <Navigate to={user ? HOME_BY_ROLE[user.role] : '/login'} replace />
}

/** /hr/positions/:id — open the right tab for the position's state. */
function PositionRedirect() {
  const { id = '' } = useParams()
  const { data, error, loading, reload } = useLoad<PositionSummary>(`/positions/${id}`)

  if (loading && !data) return <div className="page"><Loading /></div>
  if (error || !data) return <div className="page"><ErrorState message={error ?? 'Position not found'} onRetry={reload} /></div>

  return <Navigate to={`/hr/positions/${id}/${data.status === 'approved' ? 'ranking' : 'skills'}`} replace />
}

function NotFound() {
  const { user } = useAuth()

  return (
    <div className="page">
      <div className="card">
        <Empty
          title="Page not found"
          action={
            <Link className="btn primary sm" to={user ? HOME_BY_ROLE[user.role] : '/login'}>
              Go to your home page
            </Link>
          }
        >
          The page you opened does not exist or you do not have access to it.
        </Empty>
      </div>
    </div>
  )
}

const hr = (page: ReactNode) => <RequireRole roles={['hr']}>{page}</RequireRole>
const interviewer = (page: ReactNode) => <RequireRole roles={['interviewer']}>{page}</RequireRole>
const manager = (page: ReactNode) => <RequireRole roles={['hiring_manager']}>{page}</RequireRole>
const management = (page: ReactNode) => <RequireRole roles={['management']}>{page}</RequireRole>

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/auth/callback" element={<AuthCallback />} />
      <Route path="/" element={<Home />} />

      <Route element={<Protected />}>
        {/* HR */}
        <Route path="/hr" element={hr(<HrHome />)} />
        <Route path="/hr/positions" element={hr(<Positions />)} />
        <Route path="/hr/positions/new" element={hr(<PositionNew />)} />
        <Route path="/hr/positions/:id" element={hr(<PositionRedirect />)} />
        <Route path="/hr/positions/:id/skills" element={hr(<Skills />)} />
        <Route path="/hr/positions/:id/intake" element={<Navigate to="/hr/upload" replace />} />
        <Route path="/hr/positions/:id/ranking" element={hr(<Ranking />)} />
        <Route path="/hr/positions/:id/team" element={<Navigate to="/hr/positions" replace />} />
        <Route path="/hr/positions/:id/check" element={hr(<Check />)} />
        <Route path="/hr/upload" element={hr(<Upload />)} />
        <Route path="/hr/interviews" element={hr(<BookIndex />)} />
        <Route path="/hr/interviews/:id" element={hr(<BookRoute />)} />
        <Route path="/hr/consent" element={hr(<Consent />)} />
        <Route path="/hr/progress" element={hr(<Progress />)} />
        <Route path="/hr/rankings" element={hr(<RankingIndex />)} />
        <Route path="/hr/candidates/:id/evidence" element={hr(<Evidence />)} />
        <Route path="/hr/candidates/:id/review" element={hr(<Review />)} />
        <Route path="/hr/candidates/:id/hidden-text" element={hr(<HiddenText />)} />
        <Route path="/hr/intake" element={<Navigate to="/hr/upload" replace />} />
        <Route path="/hr/candidates" element={<Navigate to="/hr/pipeline" replace />} />
        <Route path="/hr/candidates/:id" element={hr(<CandidateRecord />)} />
        <Route path="/hr/data-requests" element={hr(<DataRequests />)} />
        <Route path="/hr/retention" element={hr(<Retention />)} />
        <Route path="/hr/notice" element={<Navigate to="/hr/privacy" replace />} />
        <Route path="/hr/scans" element={<Navigate to="/hr/rankings" replace />} />
        <Route path="/hr/scans/:id" element={<Navigate to="/hr/rankings" replace />} />
        <Route path="/hr/privacy" element={hr(<FairnessPrivacy />)} />
        <Route path="/hr/pipeline" element={hr(<Pipeline />)} />
        <Route path="/hr/messages" element={hr(<Messages />)} />
        <Route path="/hr/validation" element={<Navigate to="/hr/rankings" replace />} />
        <Route path="/hr/audit" element={hr(<Audit />)} />
        <Route path="/hr/team" element={hr(<Team />)} />

        {/* HR admin */}
        <Route path="/admin/users" element={<Navigate to="/hr/team" replace />} />
        <Route path="/admin/settings" element={<Navigate to="/hr/privacy" replace />} />

        {/* Interviewer */}
        <Route path="/interviews" element={interviewer(<MyInterviews />)} />
        <Route path="/interviews/availability" element={interviewer(<Availability />)} />
        <Route path="/interviews/packs" element={interviewer(<MyInterviews key="packs" view="packs" />)} />
        <Route path="/interviews/scorecards" element={interviewer(<MyInterviews key="scorecards" view="scorecards" />)} />
        <Route path="/interviews/summaries" element={interviewer(<MyInterviews key="summaries" view="summaries" />)} />
        <Route path="/interviews/:id/pack" element={interviewer(<QuestionPack />)} />
        <Route path="/interviews/:id/scorecard" element={interviewer(<Scorecard />)} />
        <Route path="/interviews/:id/summary" element={interviewer(<Summary />)} />

        {/* Hiring manager */}
        <Route path="/hm" element={manager(<Decisions />)} />
        <Route path="/hm/compare" element={manager(<CompareIndex />)} />
        <Route path="/hm/positions/:id/compare" element={manager(<Compare />)} />
        <Route path="/hm/audit" element={manager(<Audit />)} />
        <Route path="/hm/decisions" element={<Navigate to="/hm" replace />} />
        
        {/* Management */}
        <Route path="/mgmt" element={management(<MgmtDashboard />)} />
        <Route path="/mgmt/audit" element={management(<Audit />)} />
        <Route path="/mgmt/reports" element={<Navigate to="/mgmt" replace />} />

        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  )
}
