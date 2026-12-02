// Configuration: Update these if your school server uses different ports
const USER_SERVICE_URL = '/user_service/api';
const TASK_SERVICE_URL = '/task_service/api';

// Workflow stages. Ownership (assigned_user_id) is separate from status.
const TASK_STATUSES = [
    { value: 'backlog', label: 'Backlog' },
    { value: 'in_progress', label: 'In Progress' },
    { value: 'completed', label: 'Complete' }
];

function statusLabel(status) {
    const match = TASK_STATUSES.find(s => s.value === status);
    return match ? match.label : status;
}

function statusSwitchHtml(taskId, currentStatus) {
    return `
        <div class="status-switch" role="group" aria-label="Task status">
            ${TASK_STATUSES.map(s => `
                <button type="button"
                    class="status-switch-btn ${s.value === currentStatus ? 'active' : ''}"
                    data-status="${s.value}"
                    onclick="event.stopPropagation(); setTaskStatus(${taskId}, '${s.value}')">${s.label}</button>
            `).join('')}
        </div>`;
}

let allSkills = [];
let allUsers = [];
let allTasks = [];
let currentModalTask = null;
let isEditMode = false;

const USERS_PER_PAGE = 5;
let userPage = 1;

// Leave the rest of the file exactly the same...

document.addEventListener('DOMContentLoaded', () => {
    if (!requireLogin()) return;
    applyRoleUI();
    handleGoogleCallback();
    loadDashboardData();
});

// Kept for backward compatibility but no longer used in navigation
function showSection(id, el) {
    document.querySelectorAll('.tab-section').forEach(s => s.style.display = 'none');
    const target = document.getElementById(id);
    if (target) target.style.display = 'block';

    document.querySelectorAll('.nav-links li').forEach(li => li.classList.remove('active'));
    if (el) el.classList.add('active');

    if (id === 'project-section') {
        loadProjects();
    }
}

window.showSection = showSection;

// --- COLLAPSIBLE FORM PANELS ---
function togglePanel(btn) {
    const panel = btn.closest('.panel');
    if (!panel) return;
    const body = panel.querySelector('.panel-body');
    if (!body) return;

    const isOpen = panel.classList.contains('open');

    btn.setAttribute('aria-expanded', String(!isOpen));

    if (isOpen) {
        // Closing: lock in the current rendered height, then animate down to 0
        body.style.height = body.scrollHeight + 'px';
        requestAnimationFrame(() => {
            body.style.height = '0px';
        });
        panel.classList.remove('open');
    } else {
        // Opening: animate from 0 to the content's natural height,
        // then release to 'auto' so content can still resize freely
        panel.classList.add('open');
        body.style.height = body.scrollHeight + 'px';
        body.addEventListener('transitionend', function onDone(e) {
            if (e.propertyName === 'height' && panel.classList.contains('open')) {
                body.style.height = 'auto';
                body.removeEventListener('transitionend', onDone);
            }
        });

        const firstField = body.querySelector('input, select, textarea');
        if (firstField) firstField.focus();
    }
}
window.togglePanel = togglePanel;

// --- DATA LOADING ---
async function loadDashboardData() {
    await Promise.all([loadSkills(), loadUsers(), loadTasks()]);
    updateStats();
    populateSkillDropdowns();
    renderSkillManager();
    if (isAdmin()) await populateParentSelector();

    const deadlineInput = document.getElementById('task-deadline');
    if (deadlineInput && !deadlineInput.value) {
        const def = new Date();
        def.setDate(def.getDate() + 7);
        deadlineInput.value = def.toISOString().split('T')[0];
    }

    if (isAdmin() && document.getElementById('project-container')) {
        loadProjects();
    }
}

function formatDeadlineDisplay(dateStr) {
    if (!dateStr) return 'No deadline';
    try {
        const clean = dateStr.includes('T') ? dateStr.split('T')[0] : dateStr;
        const parts = clean.split('-');
        if (parts.length === 3) {
            const d = new Date(Date.UTC(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10)));
            return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
        }
        return dateStr;
    } catch (e) {
        return dateStr;
    }
}

async function loadSkills() {
    try {
        const response = await apiFetch(`${USER_SERVICE_URL}/skills`);
        if (!response.ok) {
            console.error(`Skills API error: ${response.status}`);
            allSkills = [];
            return;
        }
        const data = await response.json();
        allSkills = Array.isArray(data) ? data : [];
    } catch (err) {
        console.error("Error loading skills:", err);
        allSkills = [];
    }
}

function populateSkillDropdowns() {
    const taskSkillReq = document.getElementById('task-skill-req');
    if (taskSkillReq && taskSkillReq.options.length <= 1) {
        taskSkillReq.innerHTML = '<option value="">Select skill...</option>' +
            allSkills.map(s => `<option value="${s.name}">${s.name}</option>`).join('');
    }

    const skillSelector = document.getElementById('user-skill-selector');
    if (skillSelector) {
        skillSelector.innerHTML = allSkills.map(s => `
            <label class="skill-checkbox">
                <input type="checkbox" value="${s.name}" name="user-skills">
                <span>${s.name}</span>
            </label>
        `).join('');
    }
}

async function populateParentSelector() {
    const parentSelect = document.getElementById('task-parent');
    if (!parentSelect) return;
    try {
        const response = await apiFetch(`${TASK_SERVICE_URL}/projects`);
        if (!response.ok) {
            console.error(`Projects API error: ${response.status}`);
            parentSelect.innerHTML = '<option value="">-- No Parent --</option>';
            return;
        }
        const projects = await response.json();
        const projectList = Array.isArray(projects) ? projects : [];
        parentSelect.innerHTML = '<option value="">-- No Parent --</option>' +
            projectList.map(p => `<option value="${p.id}">${p.title}</option>`).join('');
    } catch (err) {
        console.error("Error loading projects for parent selector:", err);
        parentSelect.innerHTML = '<option value="">-- No Parent --</option>';
    }
}

function toggleParentSelector() {
    const typeSelect = document.getElementById('task-type');
    const parentSelect = document.getElementById('task-parent');
    if (typeSelect && parentSelect) {
        parentSelect.style.display = typeSelect.value === 'task' ? 'block' : 'none';
    }
}

// --- STATS & PROGRESS ---
function updateStats() {
    const tasks = Array.isArray(allTasks) ? allTasks : [];
    const users = Array.isArray(allUsers) ? allUsers : [];

    const backlogCount = tasks.filter(t => t.status === 'backlog' && t.task_type === 'task').length;
    const userCount = users.length;
    const totalTasks = tasks.filter(t => t.task_type === 'task').length;
    const completedTasks = tasks.filter(t => t.status === 'completed' && t.task_type === 'task').length;
    const completionRate = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
    const velocity = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 10) : 0;

    const statUnassigned = document.getElementById('stat-unassigned');
    if (statUnassigned) statUnassigned.textContent = backlogCount;
    const statUsers = document.getElementById('stat-users');
    if (statUsers) statUsers.textContent = userCount;
    const statCompletion = document.getElementById('stat-completion');
    if (statCompletion) statCompletion.textContent = completionRate + '%';
    const statCompletionBar = document.getElementById('stat-completion-bar');
    if (statCompletionBar) statCompletionBar.style.width = completionRate + '%';
    const statVelocity = document.getElementById('stat-velocity');
    if (statVelocity) statVelocity.textContent = velocity;
    const statVelocityBar = document.getElementById('stat-velocity-bar');
    if (statVelocityBar) statVelocityBar.style.width = Math.min(velocity * 10, 100) + '%';

    // Project stats
    const projects = tasks.filter(t => t.task_type === 'project');
    const activeProjects = projects.filter(p => p.progress_percent < 100).length;
    const avgCompletion = projects.length > 0
        ? Math.round(projects.reduce((sum, p) => sum + (p.progress_percent || 0), 0) / projects.length)
        : 0;

    const statActiveProjects = document.getElementById('stat-active-projects');
    if (statActiveProjects) statActiveProjects.textContent = activeProjects;
    const statAvgCompletion = document.getElementById('stat-avg-completion');
    if (statAvgCompletion) statAvgCompletion.textContent = avgCompletion + '%';
    const statAvgBar = document.getElementById('stat-avg-bar');
    if (statAvgBar) statAvgBar.style.width = avgCompletion + '%';
}

// --- USER SERVICE LOGIC ---
async function loadUsers() {
    try {
        const response = await apiFetch(`${USER_SERVICE_URL}/users`);
        if (!response.ok) {
            console.error(`Users API error: ${response.status}`);
            allUsers = [];
            renderUsers();
            return;
        }
        const data = await response.json();
        allUsers = Array.isArray(data) ? data : [];
        renderUsers();
    } catch (err) {
        console.error("Error loading users:", err);
        allUsers = [];
        renderUsers();
    }
}

function handleUserFilter() {
    userPage = 1;
    renderUsers();
}
window.handleUserFilter = handleUserFilter;

function goToUserPage(page) {
    userPage = page;
    renderUsers();
    const container = document.getElementById('user-container');
    if (container) container.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
window.goToUserPage = goToUserPage;

function getVisibleUsers() {
    const users = Array.isArray(allUsers) ? allUsers.slice() : [];
    const filterInput = document.getElementById('user-filter');
    const term = filterInput ? filterInput.value.trim().toLowerCase() : '';

    // When a filter is active, keep its order and skip pinning the signed-in member.
    if (term) {
        return users.filter(user => {
            const skills = (Array.isArray(user.skills) && user.skills.length ? user.skills : [user.skill])
                .filter(Boolean)
                .join(' ');
            return `${user.name || ''} ${user.email || ''} ${skills}`.toLowerCase().includes(term);
        });
    }

    const sessionId = getSession()?.user?.id;
    if (sessionId != null) {
        users.sort((a, b) => {
            if (a.id === sessionId) return -1;
            if (b.id === sessionId) return 1;
            return 0;
        });
    }
    return users;
}

function renderUsers() {
    const container = document.getElementById('user-container');
    if (!container) return;

    if (!Array.isArray(allUsers) || allUsers.length === 0) {
        container.innerHTML = `
            <div class="empty-state" id="user-empty">
                <div class="empty-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32">
                        <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/>
                        <circle cx="9" cy="7" r="4"/>
                        <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>
                    </svg>
                </div>
                <p>No team members yet &mdash; add one above!</p>
            </div>`;
        renderUserPagination(0, 1, 0, 0);
        return;
    }

    const users = getVisibleUsers();
    if (users.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32">
                        <circle cx="11" cy="11" r="7"/>
                        <path d="M21 21l-4.35-4.35"/>
                    </svg>
                </div>
                <p>No team members match that filter.</p>
            </div>`;
        renderUserPagination(0, 1, 0, 0);
        return;
    }

    const totalPages = Math.max(1, Math.ceil(users.length / USERS_PER_PAGE));
    if (userPage > totalPages) userPage = totalPages;
    if (userPage < 1) userPage = 1;

    const start = (userPage - 1) * USERS_PER_PAGE;
    const pageUsers = users.slice(start, start + USERS_PER_PAGE);

    container.innerHTML = pageUsers.map(renderUserRow).join('');
    renderUserPagination(users.length, totalPages, start, pageUsers.length);
}

function renderUserRow(user) {
    const connected = Boolean(user.google_connected);
    const canManageGoogle = isAdmin() || user.id === getSession()?.user?.id;
    const connectedEmail = user.google_email || user.email || 'Google account';
    const googleAction = connected
        ? `<div class="gmail-status connected" title="AssignMate sends this member's email from their connected Gmail account">
                <span class="gmail-status-dot"></span>
                <div class="gmail-status-copy">
                    <div class="gmail-status-label">Gmail connected</div>
                    <div class="gmail-status-email">${escapeHtml(connectedEmail)}</div>
                </div>
                <button class="gmail-reconnect" onclick="connectGoogle(${user.id})">Reconnect</button>
           </div>`
        : `<button class="btn btn-ghost gmail-connect-btn" onclick="connectGoogle(${user.id})" title="Authorize Gmail sending for this member">
                <span class="gmail-mark">✉</span>
                Connect Google
           </button>`;

    return `
        <div class="user-row">
            <div class="user-identity">
                <div class="user-avatar" style="background-image: url('${user.avatar_url || ''}'); background-size: cover;">
                    ${user.avatar_url ? '' : escapeHtml(user.name).charAt(0)}
                </div>
                <div class="user-info">
                    <div class="user-row-name">${escapeHtml(user.name)}</div>
                    <div class="user-email-line">
                        <span>✉</span>
                        <span>${escapeHtml(user.email || 'No email set')}</span>
                    </div>
                    <div class="user-skills">
                        ${(user.skills || [user.skill]).map(sk => `<span class="tag">${escapeHtml(sk)}</span>`).join('')}
                    </div>
                    ${user.google_email && user.email && user.email.toLowerCase() !== user.google_email.toLowerCase()
                        ? `<div class="tag" style="font-size: 0.72rem; color: var(--amber); margin-top: 4px;">⚠ Emails go to ${escapeHtml(user.email)} (not their Google account)</div>`
                        : ''}
                </div>
            </div>
            <div class="user-actions">
                ${canManageGoogle ? googleAction : ''}
                ${isAdmin() ? `<button class="btn btn-ghost" onclick="deleteUser(${user.id})" style="color: #ef4444; border-color: #fca5a5;">Delete</button>` : ''}
            </div>
        </div>
    `;
}

function renderUserPagination(total, totalPages, start, count) {
    const pagination = document.getElementById('user-pagination');
    if (!pagination) return;

    if (total === 0) {
        pagination.hidden = true;
        pagination.innerHTML = '';
        return;
    }

    const end = start + count;
    const pageNumbers = [];
    for (let p = 1; p <= totalPages; p++) {
        if (totalPages <= 7 || p === 1 || p === totalPages || Math.abs(p - userPage) <= 1) {
            pageNumbers.push(p);
        } else if (pageNumbers[pageNumbers.length - 1] !== '…') {
            pageNumbers.push('…');
        }
    }

    pagination.hidden = false;
    pagination.innerHTML = `
        <span class="pagination-info">Showing ${start + 1}–${end} of ${total}</span>
        <div class="pagination-controls">
            <button type="button" class="pagination-btn" onclick="goToUserPage(${userPage - 1})" ${userPage === 1 ? 'disabled' : ''} aria-label="Previous page">‹</button>
            ${pageNumbers.map(p => p === '…'
                ? `<span class="pagination-ellipsis">…</span>`
                : `<button type="button" class="pagination-btn ${p === userPage ? 'active' : ''}" onclick="goToUserPage(${p})" ${p === userPage ? 'aria-current="page"' : ''}>${p}</button>`
            ).join('')}
            <button type="button" class="pagination-btn" onclick="goToUserPage(${userPage + 1})" ${userPage === totalPages ? 'disabled' : ''} aria-label="Next page">›</button>
        </div>`;
}

async function addUser() {
    const name = document.getElementById('user-name').value.trim();
    const emailInput = document.getElementById('user-email');
    const email = emailInput ? emailInput.value.trim() : '';
    const avatar_url = document.getElementById('user-avatar').value.trim() || null;
    const skillCheckboxes = document.querySelectorAll('input[name="user-skills"]:checked');
    const skills = Array.from(skillCheckboxes).map(cb => cb.value);

    if (!name) return alert("Please enter a name");
    if (!email) return alert("Please enter their real email");
    if (skills.length === 0) return alert("Please select at least one skill");

    try {
        const response = await apiFetch(`${USER_SERVICE_URL}/users`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, email, skills, avatar_url })
        });
        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            return alert(data.error || "Failed to add user");
        }

        document.getElementById('user-name').value = '';
        if (emailInput) emailInput.value = '';
        document.getElementById('user-avatar').value = '';
        skillCheckboxes.forEach(cb => cb.checked = false);
        loadUsers();
        updateStats();
    } catch (err) {
        alert("Failed to add user to Service A");
    }
}

async function addNewSkill() {
    const name = document.getElementById('new-skill-name').value.trim();
    if (!name) return alert("Please enter a skill name");

    try {
        const response = await apiFetch(`${USER_SERVICE_URL}/skills`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });

        if (response.ok) {
            document.getElementById('new-skill-name').value = '';
            await loadSkills();
            populateSkillDropdowns();
            renderSkillManager();
        } else {
            const data = await response.json().catch(() => ({}));
            alert(data.error || 'Failed to add skill');
        }
    } catch (err) {
        alert("Failed to add skill");
    }
}

function renderSkillManager() {
    const list = document.getElementById('skill-list');
    if (!list) return;

    if (allSkills.length === 0) {
        list.innerHTML = '<span class="form-hint">No skills yet</span>';
        return;
    }

    list.innerHTML = allSkills.map(skill => `
        <span class="skill-chip">
            ${escapeHtml(skill.name)}
            ${isAdmin() ? `<button type="button" class="skill-chip-remove" title="Remove ${escapeHtml(skill.name)}" onclick="deleteSkill(${skill.id}, '${escapeHtml(skill.name)}')">&times;</button>` : ''}
        </span>
    `).join('');
}

async function deleteSkill(skillId, skillName) {
    if (!confirm(`Remove the skill "${skillName}"? It will be taken off every member.`)) return;

    try {
        const response = await apiFetch(`${USER_SERVICE_URL}/skills/${skillId}`, { method: 'DELETE' });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            alert(data.error || 'Failed to remove skill');
            return;
        }

        await loadSkills();
        populateSkillDropdowns();
        renderSkillManager();
        await loadUsers();
        showToast(`Removed skill "${skillName}"`);
    } catch (err) {
        alert('Failed to remove skill: ' + err.message);
    }
}
window.deleteSkill = deleteSkill;

// --- TASK SERVICE LOGIC ---
async function loadTasks() {
    try {
        const response = await apiFetch(`${TASK_SERVICE_URL}/tasks`);
        if (!response.ok) {
            console.error(`Tasks API error: ${response.status}`);
            allTasks = [];
            return;
        }
        const data = await response.json();
        allTasks = Array.isArray(data) ? data : [];
        const container = document.getElementById('task-container');
        if (!container) return;
        const displayTasks = allTasks.filter(t => t.task_type !== 'project');

        if (displayTasks.length === 0) {
            container.innerHTML = `
                <div class="empty-state" id="task-empty">
                    <div class="empty-icon">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32">
                            <rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/>
                            <rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>
                        </svg>
                    </div>
                    <p>No tasks yet &mdash; create one above!</p>
                </div>`;
            return;
        }

        container.innerHTML = displayTasks.map(task => renderTaskCard(task)).join('');
    } catch (err) {
        console.error("Error loading tasks:", err);
        allTasks = [];
    }
}

function renderTaskCard(task) {
    const assignedUser = allUsers.find(u => u.id === task.assigned_user_id);
    const isProjectChild = task.parent_id ? true : false;
    const deadlineFormatted = formatDeadlineDisplay(task.deadline);

    return `
        <div class="task-card ${task.status}" onclick="openTaskModal(${task.id})" style="cursor: pointer;">
            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 8px; gap: 6px;">
                <div style="display: flex; flex-wrap: wrap; gap: 4px; align-items: center;">
                    <span class="tag">${escapeHtml(task.required_skill)}</span>
                    <span class="tag tag-deadline" title="All-day deadline">📅 ${escapeHtml(deadlineFormatted)}</span>
                </div>
                ${isAdmin() ? `<button class="btn btn-ghost" onclick="event.stopPropagation(); deleteTask(${task.id})" style="padding: 2px 8px; font-size: 0.75rem; color: #ef4444; border: none;">&#10006;</button>` : ''}
            </div>
            <div style="flex: 1;">
                <h3>${escapeHtml(task.title)}</h3>
                <p style="font-size: 0.8rem; color: var(--text-muted); margin-bottom: 8px;">
                    ${task.description ? escapeHtml(task.description.substring(0, 60)) + (task.description.length > 60 ? '...' : '') : 'No description'}
                </p>
                <div style="display: flex; align-items: center; gap: 6px; margin-bottom: 8px;">
                    <span class="status-badge ${task.status}">${statusLabel(task.status)}</span>
                    ${isProjectChild ? '<span class="tag blue">Sub-task</span>' : ''}
                    ${task.assigned_user_id
                        ? (task.calendar_synced
                            ? '<span class="tag success" style="font-size: 0.7rem;">📅 Calendar synced</span>'
                            : '<span class="tag" style="font-size: 0.7rem; color: var(--amber);">📅 Syncing automatically</span>')
                        : ''}
                </div>
            </div>
            ${assignedUser ? `
                <div style="display: flex; align-items: center; gap: 8px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border);">
                    <div class="user-avatar small" style="background-image: url('${assignedUser.avatar_url || ''}'); background-size: cover;">
                        ${assignedUser.avatar_url ? '' : escapeHtml(assignedUser.name).charAt(0)}
                    </div>
                    <div style="display: flex; flex-direction: column; overflow: hidden;">
                        <span style="font-size: 0.8rem; font-weight: 600; color: var(--text);">${escapeHtml(assignedUser.name)}</span>
                        <span style="font-size: 0.7rem; color: var(--text-muted); font-family: var(--font-mono);">${escapeHtml(assignedUser.email || task.assigned_user_email || 'No email')}</span>
                    </div>
                </div>
            ` : ''}
            ${!task.assigned_user_id
                ? (isAdmin()
                    ? `<button class="btn btn-primary" style="margin-top: 14px; width: 100%;"
                       onclick="event.stopPropagation(); autoAssign(${task.id})">Auto-Assign Task</button>`
                    : '<div class="tag" style="margin-top: 14px;">No owner yet</div>')
                : `<div style="display: flex; flex-direction: column; gap: 6px; margin-top: 14px;">
                    <button class="btn btn-calendar" style="width: 100%; font-size: 0.78rem;"
                     onclick="event.stopPropagation(); openInGoogleCalendar(${task.id})">
                        <span>📅</span>
                        <span>Open in Google Calendar</span>
                    </button>
                    <button class="btn btn-ghost" style="width: 100%; font-size: 0.75rem;"
                     onclick="event.stopPropagation(); resendEmail(${task.id}, this)">Resend email</button>
                 </div>`}
            <div style="margin-top: 12px;">
                ${statusSwitchHtml(task.id, task.status)}
            </div>
        </div>
    `;
}

async function loadProjects() {
    try {
        const response = await apiFetch(`${TASK_SERVICE_URL}/projects`);
        if (!response.ok) {
            console.error(`Projects API error: ${response.status}`);
            const container = document.getElementById('project-container');
            if (container) container.innerHTML = '<div class="empty-state"><p>Unable to load projects.</p></div>';
            return;
        }
        const projects = await response.json();
        const projectList = Array.isArray(projects) ? projects : [];
        const container = document.getElementById('project-container');

        if (projectList.length === 0) {
            container.innerHTML = `
                <div class="empty-state" id="project-empty">
                    <div class="empty-icon">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" width="32" height="32">
                            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                        </svg>
                    </div>
                    <p>No projects yet &mdash; create one above!</p>
                </div>`;
            return;
        }

        container.innerHTML = projectList.map(project => `
            <div class="project-card" onclick="openTaskModal(${project.id})" style="cursor: pointer;">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 12px;">
                    <div>
                        <span class="tag">Project</span>
                        <h3 style="margin-top: 6px;">${escapeHtml(project.title)}</h3>
                        <p style="font-size: 0.85rem; color: var(--text-muted);">
                            ${project.description ? escapeHtml(project.description.substring(0, 80)) + '...' : 'No description'}
                        </p>
                    </div>
                    <span class="project-progress-value">${project.progress?.progress || 0}%</span>
                </div>
                <div class="progress-bar">
                    <div class="progress-fill" style="width: ${project.progress?.progress || 0}%"></div>
                </div>
                <div style="display: flex; justify-content: space-between; margin-top: 8px; font-size: 0.75rem; color: var(--text-muted);">
                    <span>${project.progress?.completed || 0} / ${project.progress?.total || 0} tasks completed</span>
                    <span>${statusLabel(project.status)}</span>
                </div>
            </div>
        `).join('');

        const statActiveProjects = document.getElementById('stat-active-projects');
        if (statActiveProjects) statActiveProjects.textContent = projectList.filter(p => (p.progress?.progress || 0) < 100).length;

        const avgCompletion = projectList.length > 0
            ? Math.round(projectList.reduce((sum, p) => sum + (p.progress?.progress || 0), 0) / projectList.length)
            : 0;
        const statAvgCompletion = document.getElementById('stat-avg-completion');
        if (statAvgCompletion) statAvgCompletion.textContent = avgCompletion + '%';
        const statAvgBar = document.getElementById('stat-avg-bar');
        if (statAvgBar) statAvgBar.style.width = avgCompletion + '%';
    } catch (err) {
        console.error("Error loading projects:", err);
    }
}

async function createTask() {
    const title = document.getElementById('task-title').value.trim();
    const required_skill = document.getElementById('task-skill-req').value;
    const description = document.getElementById('task-description').value.trim();
    const specifications = document.getElementById('task-specifications').value.trim();
    const parent_id = document.getElementById('task-parent').value;
    const deadlineInput = document.getElementById('task-deadline');
    const deadline = deadlineInput ? deadlineInput.value : null;

    if (!title) return alert("Enter task title");
    if (!required_skill) return alert("Select a required skill");

    try {
        await apiFetch(`${TASK_SERVICE_URL}/tasks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title,
                required_skill,
                description,
                specifications,
                deadline,
                task_type: 'task',
                parent_id: parent_id || null
            })
        });
        document.getElementById('task-title').value = '';
        document.getElementById('task-description').value = '';
        document.getElementById('task-specifications').value = '';
        document.getElementById('task-parent').value = '';

        if (deadlineInput) {
            const def = new Date();
            def.setDate(def.getDate() + 7);
            deadlineInput.value = def.toISOString().split('T')[0];
        }

        await loadTasks();
        await populateParentSelector();
        updateStats();
        showToast("Task created with all-day deadline!");
    } catch (err) {
        alert("Failed to create task in Service B");
    }
}

async function createProject() {
    const title = document.getElementById('project-title').value.trim();
    const description = document.getElementById('project-description').value.trim();
    const specifications = document.getElementById('project-specifications').value.trim();

    if (!title) return alert("Enter project title");

    try {
        await apiFetch(`${TASK_SERVICE_URL}/tasks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                title,
                required_skill: 'project-management',
                description,
                specifications,
                task_type: 'project',
                parent_id: null
            })
        });
        document.getElementById('project-title').value = '';
        document.getElementById('project-description').value = '';
        document.getElementById('project-specifications').value = '';
        await loadProjects();
        await populateParentSelector();
        updateStats();
    } catch (err) {
        alert("Failed to create project");
    }
}

// --- TASK MODAL ---
async function openTaskModal(taskId) {
    try {
        const response = await apiFetch(`${TASK_SERVICE_URL}/tasks/${taskId}`);
        const task = await response.json();
        currentModalTask = task;
        isEditMode = false;
        renderModal();
        document.getElementById('task-modal').style.display = 'flex';
    } catch (err) {
        console.error("Error loading task details:", err);
    }
}

function closeTaskModal() {
    document.getElementById('task-modal').style.display = 'none';
    currentModalTask = null;
    isEditMode = false;
}

function renderModal() {
    const task = currentModalTask;
    if (!task) return;

    const assignedUser = allUsers.find(u => u.id === task.assigned_user_id);

    document.getElementById('modal-type-tag').textContent = task.task_type === 'project' ? 'Project' : 'Task';
    document.getElementById('modal-title-display').textContent = task.title;

    const body = document.getElementById('modal-body');
    const editBtn = document.getElementById('modal-edit-btn');
    const cancelBtn = document.getElementById('modal-cancel-btn');
    editBtn.style.display = isAdmin() ? 'inline-block' : 'none';

    if (isEditMode) {
        editBtn.textContent = 'Save';
        editBtn.onclick = saveTaskEdit;
        cancelBtn.style.display = 'inline-block';

        body.innerHTML = `
            <div class="modal-field">
                <label>Title</label>
                <input type="text" id="edit-title" value="${escapeHtml(task.title)}">
            </div>
            <div class="modal-field">
                <label>All-Day Deadline</label>
                <input type="date" id="edit-deadline" value="${task.deadline ? (task.deadline.includes('T') ? task.deadline.split('T')[0] : task.deadline) : ''}">
            </div>
            <div class="modal-field">
                <label>Description</label>
                <textarea id="edit-description" rows="3">${escapeHtml(task.description || '')}</textarea>
            </div>
            <div class="modal-field">
                <label>Detailed Specifications</label>
                <textarea id="edit-specifications" rows="3">${escapeHtml(task.specifications || '')}</textarea>
            </div>
            <div class="modal-field">
                <label>Required Skill</label>
                <select id="edit-skill">
                    ${allSkills.map(s => `<option value="${s.name}" ${s.name === task.required_skill ? 'selected' : ''}>${s.name}</option>`).join('')}
                </select>
            </div>
            <div class="modal-field">
                <label>Status</label>
                <select id="edit-status">
                    ${TASK_STATUSES.map(s => `<option value="${s.value}" ${s.value === task.status ? 'selected' : ''}>${s.label}</option>`).join('')}
                </select>
            </div>
        `;
    } else {
        editBtn.textContent = 'Edit';
        editBtn.onclick = toggleEditMode;
        cancelBtn.style.display = 'none';

        let subtasksHtml = '';
        if (task.task_type === 'project' && task.subtasks) {
            subtasksHtml = `
                <div class="modal-section">
                    <h4>Sub-tasks (${task.subtasks.length})</h4>
                    <div class="progress-bar" style="margin: 10px 0;">
                        <div class="progress-fill" style="width: ${task.progress?.progress || 0}%"></div>
                    </div>
                    <div class="subtask-list">
                        ${task.subtasks.map(st => `
                            <div class="subtask-item ${st.status}">
                                <span>${escapeHtml(st.title)}</span>
                                <span class="status-badge ${st.status}">${statusLabel(st.status)}</span>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `;
        }

        body.innerHTML = `
            <div class="modal-meta">
                <div class="modal-meta-item">
                    <span class="modal-meta-label">Status</span>
                    <span class="status-badge ${task.status}">${statusLabel(task.status)}</span>
                </div>
                <div class="modal-meta-item">
                    <span class="modal-meta-label">All-Day Deadline</span>
                    <span class="tag tag-deadline">📅 ${escapeHtml(formatDeadlineDisplay(task.deadline))}</span>
                </div>
                <div class="modal-meta-item">
                    <span class="modal-meta-label">Required Skill</span>
                    <span class="tag">${escapeHtml(task.required_skill)}</span>
                </div>
                ${assignedUser ? `
                    <div class="modal-meta-item">
                        <span class="modal-meta-label">Assigned To</span>
                        <div style="display: flex; flex-direction: column; gap: 4px;">
                            <div style="display: flex; align-items: center; gap: 6px;">
                                <div class="user-avatar small" style="background-image: url('${assignedUser.avatar_url || ''}'); background-size: cover;">
                                    ${assignedUser.avatar_url ? '' : escapeHtml(assignedUser.name).charAt(0)}
                                </div>
                                <span>${escapeHtml(assignedUser.name)}</span>
                            </div>
                            <span style="font-size: 0.72rem; color: var(--text-muted); font-family: var(--font-mono);">${escapeHtml(assignedUser.email || task.assigned_user_email || '')}</span>
                        </div>
                    </div>
                ` : '<div class="modal-meta-item"><span class="modal-meta-label">Assigned To</span><span style="color: var(--text-muted);">Unassigned</span></div>'}
            </div>

            <!-- Google Calendar Box -->
            <div class="modal-calendar-box">
                <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
                    <div style="display: flex; align-items: center; gap: 8px;">
                        <span style="font-size: 1.15rem;">📅</span>
                        <h4 style="margin: 0; font-size: 0.95rem;">Google Calendar Integration</h4>
                    </div>
                    <span class="status-badge ${task.calendar_synced ? 'completed' : task.assigned_user_id ? 'in_progress' : 'backlog'}" style="font-size: 0.72rem;">
                        ${task.calendar_synced ? '✓ On Google Calendar' : task.assigned_user_id ? '• Syncing automatically' : 'Waiting for an owner'}
                    </span>
                </div>
                <p style="font-size: 0.82rem; color: var(--text-muted); line-height: 1.45; margin-bottom: 12px;">
                    ${task.assigned_user_id ?
                        (task.calendar_synced
                            ? `This <strong>all-day deadline</strong> is on <strong>${escapeHtml(task.assigned_user_name || assignedUser?.name)}</strong>'s Google Calendar for <strong>${escapeHtml(formatDeadlineDisplay(task.deadline))}</strong>.`
                            : `Once the owner connects Google, this deadline is added to their calendar automatically.`) :
                        `Assign this task to create an <strong>all-day deadline</strong> event in the member's personal Google Calendar.`}
                </p>
                <div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: center;">
                    <button class="btn btn-calendar" onclick="openInGoogleCalendar(${task.id})" ${!task.assigned_user_id ? 'disabled' : ''}>
                        <span>📅</span>
                        <span>Open in Google Calendar</span>
                    </button>
                    <a href="${TASK_SERVICE_URL}/tasks/${task.id}/calendar.ics" download="deadline-${task.id}.ics" class="btn btn-ghost" style="text-decoration: none; font-size: 0.8rem; display: inline-flex; align-items: center; gap: 4px;">
                        <span>📥</span>
                        <span>Download .ics</span>
                    </a>
                </div>
            </div>

            ${task.task_type !== 'project' ? `
                <div class="modal-section" style="margin-top: 14px;">
                    <h4>Move this task</h4>
                    ${statusSwitchHtml(task.id, task.status)}
                </div>
            ` : ''}

            <div class="modal-section" style="margin-top: 14px;">
                <h4>Description</h4>
                <p>${task.description ? escapeHtml(task.description).replace(/\n/g, '<br>') : '<em style="color: var(--text-muted);">No description provided.</em>'}</p>
            </div>
            <div class="modal-section">
                <h4>Specifications</h4>
                <p>${task.specifications ? escapeHtml(task.specifications).replace(/\n/g, '<br>') : '<em style="color: var(--text-muted);">No specifications provided.</em>'}</p>
            </div>
            ${subtasksHtml}
        `;
    }
}

function toggleEditMode() {
    isEditMode = !isEditMode;
    renderModal();
}

async function saveTaskEdit() {
    if (!currentModalTask) return;

    const updates = {
        title: document.getElementById('edit-title').value.trim(),
        deadline: document.getElementById('edit-deadline')?.value || null,
        description: document.getElementById('edit-description').value.trim(),
        specifications: document.getElementById('edit-specifications').value.trim(),
        required_skill: document.getElementById('edit-skill').value,
        status: document.getElementById('edit-status').value
    };

    try {
        await apiFetch(`${TASK_SERVICE_URL}/tasks/${currentModalTask.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(updates)
        });

        isEditMode = false;
        await loadTasks();
        await openTaskModal(currentModalTask.id);
        updateStats();
        showToast("Task updated successfully!");
    } catch (err) {
        alert("Failed to update task");
    }
}

async function setTaskStatus(taskId, status) {
    try {
        const response = await apiFetch(`${TASK_SERVICE_URL}/tasks/${taskId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status })
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown server error' }));
            console.error('setTaskStatus failed:', response.status, errorData);
            alert(`Failed to update status: ${errorData.error || response.statusText}`);
            return;
        }

        await loadTasks();
        if (isAdmin() && document.getElementById('project-container')) {
            await loadProjects();
        }
        updateStats();

        if (currentModalTask && currentModalTask.id === taskId) {
            await openTaskModal(taskId);
        }

        showToast(`Status set to ${statusLabel(status)}`);
    } catch (err) {
        alert("Failed to update task status");
    }
}
window.setTaskStatus = setTaskStatus;

function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

// --- INTEGRATION POINT ---
async function autoAssign(taskId) {
    const btn = event.target;
    const originalText = btn.textContent;
    btn.textContent = "Matching & Syncing...";
    btn.disabled = true;

    try {
        const response = await apiFetch(`${TASK_SERVICE_URL}/tasks/${taskId}/auto-assign`, {
            method: 'PUT'
        });
        const result = await response.json();

        if (response.ok) {
            await loadDashboardData();
            const memberName = result.user?.name || 'Member';
            const memberEmail = result.user?.email || result.task?.assigned_user_email || '';
            const emailSent = Boolean(result.email?.sent);
            const calendarSynced = Boolean(result.calendar?.synced);

            const parts = [`Assigned to ${memberName}`];
            parts.push(emailSent
                ? `email sent to ${result.email.to || memberEmail}`
                : `email NOT sent: ${result.email?.reason || 'unknown reason'}`);
            parts.push(calendarSynced
                ? 'calendar synced'
                : `calendar NOT synced: ${result.calendar?.reason || 'unknown reason'}`);

            showToast(parts.join(' · '), (emailSent && calendarSynced) ? '✉' : '⚠');

            if (result.calendar?.htmlLink) {
                const shouldOpen = confirm(
                    `Task successfully assigned to ${memberName}!\n\n` +
                    `📅 All-Day Deadline: ${formatDeadlineDisplay(result.task?.deadline)}\n` +
                    `✉ Member Calendar: ${memberEmail}\n\n` +
                    `Would you like to open this event in Google Calendar now?`
                );
                if (shouldOpen) {
                    window.open(result.calendar.htmlLink, '_blank');
                }
            }
        } else {
            alert(result.message || "No qualified members found");
            btn.textContent = originalText;
            btn.disabled = false;
        }
    } catch (err) {
        alert("Integration Error: Check if both services are running");
        btn.textContent = originalText;
        btn.disabled = false;
    }
}

async function resendEmail(taskId, btn) {
    if (btn) btn.disabled = true;
    try {
        const res = await apiFetch(`${TASK_SERVICE_URL}/tasks/${taskId}/send-email`, { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            alert(data.error || 'Email was not sent');
            return;
        }
        showToast(`Email sent to ${data.email?.to || 'the assignee'}`, '✉');
    } catch (err) {
        alert('Email error: ' + err.message);
    } finally {
        if (btn) btn.disabled = false;
    }
}
window.resendEmail = resendEmail;

// --- GOOGLE CALENDAR ACTIONS ---
async function openInGoogleCalendar(taskId) {
    try {
        showToast("Opening Google Calendar all-day event...");
        const res = await apiFetch(`${TASK_SERVICE_URL}/tasks/${taskId}/calendar-event`);
        if (!res.ok) throw new Error("Failed to get calendar event details");
        const data = await res.json();
        if (data.googleCalendarUrl) {
            window.open(data.googleCalendarUrl, '_blank');
        } else {
            alert("No Google Calendar URL generated for this task.");
        }
    } catch (err) {
        console.error("Calendar open error:", err);
        alert("Unable to open Google Calendar: " + err.message);
    }
}

function handleGoogleCallback() {
    const params = new URLSearchParams(window.location.search);
    const status = params.get('google');
    if (!status) return;

    if (status === 'connected') {
        showToast('Gmail connected. Assignments and reminders will send from this member’s inbox.', '✉');
    } else if (status === 'error') {
        showToast('Gmail connection failed. Check the OAuth client and redirect URI.', '⚠');
    }

    params.delete('google');
    const query = params.toString();
    history.replaceState({}, '', `${window.location.pathname}${query ? `?${query}` : ''}#user-section`);
}

function showToast(message, icon = '📅') {
    const existing = document.getElementById('assignmate-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'assignmate-toast';
    toast.className = 'calendar-toast';
    toast.innerHTML = `
        <span style="font-size: 1.15rem;">${icon}</span>
        <span>${escapeHtml(message)}</span>
    `;
    document.body.appendChild(toast);

    setTimeout(() => {
        if (toast && toast.parentNode) {
            toast.style.transition = 'opacity 0.3s ease, transform 0.3s ease';
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(10px)';
            setTimeout(() => toast.remove(), 300);
        }
    }, 4500);
}

// --- DELETE LOGIC ---
async function deleteUser(id) {
    if (!confirm("Are you sure you want to remove this team member?")) return;
    try {
        await apiFetch(`${USER_SERVICE_URL}/users/${id}`, { method: 'DELETE' });
        loadDashboardData();
    } catch (err) {
        alert("Failed to delete user");
    }
}

async function deleteTask(id) {
    if (!confirm("Are you sure you want to delete this task?")) return;
    try {
        await apiFetch(`${TASK_SERVICE_URL}/tasks/${id}`, { method: 'DELETE' });
        loadDashboardData();
        if (document.getElementById('project-section').style.display !== 'none') {
            loadProjects();
        }
    } catch (err) {
        alert("Failed to delete task");
    }
}