// Global state
let currentSessionId = null;
let attachedDocuments = []; // Documents attached to current chat session

// Utility function to show errors
function showError(message) {
    const errorDiv = document.getElementById('errorMessage');
    const errorText = document.getElementById('errorText');
    errorText.textContent = message;
    errorDiv.classList.remove('hidden');
    setTimeout(() => {
        errorDiv.classList.add('hidden');
    }, 5000);
}

// Scroll to bottom of messages container
function scrollToBottom() {
    const container = document.getElementById('messagesContainer');
    if (container) {
        // Use requestAnimationFrame for smooth scroll
        requestAnimationFrame(() => {
            container.scrollTop = container.scrollHeight;
        });
    }
}

// Get CSRF token from cookie (set in template)
function getCSRFToken() {
    let token = null;
    
    // Try to get from global variable first (set in template)
    if (typeof csrftoken !== 'undefined' && csrftoken && csrftoken !== null && csrftoken !== '') {
        token = csrftoken;
        console.log('CSRF token from global variable:', token.substring(0, 10) + '...');
    } else {
        // Fallback to reading from cookie
        token = getCookie('csrftoken');
        if (token) {
            console.log('CSRF token from cookie:', token.substring(0, 10) + '...');
        } else {
            // Try to get from hidden input (set by csrf_token tag)
            const csrfInput = document.querySelector('input[name=csrfmiddlewaretoken]');
            if (csrfInput && csrfInput.value) {
                token = csrfInput.value;
                console.log('CSRF token from hidden input:', token.substring(0, 10) + '...');
            } else {
                // Try to get from meta tag if available
                const metaToken = document.querySelector('meta[name=csrf-token]');
                if (metaToken) {
                    token = metaToken.getAttribute('content');
                    if (token) {
                        console.log('CSRF token from meta tag:', token.substring(0, 10) + '...');
                    }
                }
            }
        }
    }
    
    if (!token || token === '') {
        console.error('CSRF token is empty or not found!');
        console.log('Available cookies:', document.cookie);
    }
    
    return token;
}

function getCookie(name) {
    let cookieValue = null;
    if (document.cookie && document.cookie !== '') {
        const cookies = document.cookie.split(';');
        for (let i = 0; i < cookies.length; i++) {
            const cookie = cookies[i].trim();
            if (cookie.substring(0, name.length + 1) === (name + '=')) {
                cookieValue = decodeURIComponent(cookie.substring(name.length + 1));
                break;
            }
        }
    }
    return cookieValue;
}

// Fetch wrapper with CSRF handling
async function apiFetch(url, options = {}) {
    // Start with default options
    const defaultOptions = {
        credentials: 'include', // Include cookies for session auth
    };

    // Build headers object - start with any headers from options
    const headers = {
        ...(options.headers || {}),
    };

    // Add CSRF token for POST/PUT/DELETE requests
    // IMPORTANT: Add CSRF token AFTER other headers to ensure it's not overwritten
    if (options.method && ['POST', 'PUT', 'DELETE', 'PATCH'].includes(options.method.toUpperCase())) {
        const csrfToken = getCSRFToken();
        if (csrfToken && csrfToken.trim() !== '') {
            const trimmedToken = csrfToken.trim();
            headers['X-CSRFToken'] = trimmedToken;
            console.log('Adding CSRF token to', options.method, 'request:', url);
            console.log('Token (first 20 chars):', trimmedToken.substring(0, 20));
        } else {
            console.error('CSRF token missing or empty for', options.method, 'request to', url);
            console.log('Available cookies:', document.cookie);
            console.log('Global csrftoken variable:', typeof csrftoken !== 'undefined' ? csrftoken : 'undefined');
        }
    }

    // Set headers in defaultOptions
    defaultOptions.headers = headers;

    // Merge other options (but don't overwrite headers)
    const finalOptions = {
        ...defaultOptions,
        ...options,
        headers: defaultOptions.headers, // Ensure headers are not overwritten
    };

    try {
        const response = await fetch(url, finalOptions);
        
        if (!response.ok) {
            // Handle authentication errors
            if (response.status === 401 || response.status === 403) {
                // Try to get error details before redirecting
                try {
                    const errorData = await response.json().catch(() => ({}));
                    const errorMsg = errorData.detail || errorData.error || errorData.message || 'Authentication required';
                    console.error('Auth error:', errorMsg);
                    // Show error before redirecting
                    showError(errorMsg + '. Redirecting to login...');
                    setTimeout(() => {
                        window.location.href = '/login/?next=' + encodeURIComponent(window.location.pathname);
                    }, 1000);
                } catch (e) {
                    window.location.href = '/login/?next=' + encodeURIComponent(window.location.pathname);
                }
                return; // Return undefined to indicate redirect
            }
            
            const errorData = await response.json().catch(() => ({ detail: 'An error occurred' }));
            throw new Error(errorData.detail || errorData.error || errorData.message || `HTTP error! status: ${response.status}`);
        }
        
        return await response.json();
    } catch (error) {
        console.error('API Error:', error);
        throw error;
    }
}

// Load documents from API
async function loadDocuments() {
    const container = document.getElementById('documentsList');
    const emptyState = document.getElementById('documentsEmpty');
    const loadingState = document.getElementById('documentsLoading');
    
    try {
        // Show loading state
        emptyState?.classList.add('hidden');
        loadingState?.classList.remove('hidden');
        
        const documents = await apiFetch('/api/documents/');
        
        // Hide loading state
        loadingState?.classList.add('hidden');
        
        if (documents.length === 0) {
            container.innerHTML = '<div id="documentsEmpty" class="text-gray-500 text-sm text-center py-4">No documents yet</div>';
            return;
        }
        
        emptyState?.remove();
        container.innerHTML = documents.map(doc => `
            <div class="bg-gray-700 rounded-lg p-2 text-sm hover:bg-gray-600 transition-colors">
                <div class="flex items-center gap-2">
                    <svg class="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path>
                    </svg>
                    <span class="truncate flex-1">${escapeHtml(doc.title)}</span>
                </div>
            </div>
        `).join('');
    } catch (error) {
        console.error('Error loading documents:', error);
        loadingState?.classList.add('hidden');
        showError('Failed to load documents: ' + (error.message || 'Something went wrong'));
    }
}

// Upload document (from sidebar or chat)
async function uploadDocument(file) {
    if (!file) {
        // Trigger file input
        document.getElementById('chatFileInput').click();
        return;
    }

    const uploadAnimation = document.getElementById('uploadAnimation');
    const uploadFileName = document.getElementById('uploadFileName');

    try {
        // Show upload animation in chat area
        uploadAnimation.classList.remove('hidden');
        uploadFileName.textContent = file.name;

        const formData = new FormData();
        formData.append('file', file);
        formData.append('title', file.name);

        const uploadedDocument = await apiFetch('/api/documents/', {
            method: 'POST',
            body: formData,
            // Don't set Content-Type header, let browser set it with boundary for FormData
        });

        // Reset file input
        document.getElementById('chatFileInput').value = '';
        
        // Hide upload animation
        uploadAnimation.classList.add('hidden');
        
        // Add document to attached documents for current session
        if (currentSessionId && uploadedDocument) {
            attachedDocuments.push(uploadedDocument);
            updateDocumentAttachments();
        }
        
        // Show document in chat area as attachment
        if (currentSessionId && uploadedDocument) {
            showDocumentInChat(uploadedDocument);
        }
        
        // Reload documents list
        await loadDocuments();
    } catch (error) {
        console.error('Error uploading document:', error);
        uploadAnimation.classList.add('hidden');
        showError('Failed to upload document: ' + (error.message || 'Something went wrong'));
    }
}

// Show document attachment in chat area
function showDocumentInChat(document) {
    const container = document.getElementById('messagesContainer');
    const emptyState = document.getElementById('emptyState');
    
    if (emptyState) {
        emptyState.remove();
    }
    
    const documentHtml = `
        <div class="flex items-start gap-4 max-w-3xl mx-auto">
            <div class="w-8 h-8 rounded-full bg-blue-600 flex items-center justify-center flex-shrink-0">
                <svg class="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path>
                </svg>
            </div>
            <div class="flex-1 bg-gray-800 rounded-lg p-4 border border-blue-500">
                <div class="flex items-center justify-between">
                    <div class="flex items-center gap-2">
                        <svg class="w-5 h-5 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path>
                        </svg>
                        <span class="text-white font-medium">${escapeHtml(document.title)}</span>
                    </div>
                    <span class="text-xs text-gray-400">Just now</span>
                </div>
                <p class="text-sm text-gray-300 mt-2">Document uploaded and ready for questions</p>
            </div>
        </div>
    `;
    
    container.insertAdjacentHTML('beforeend', documentHtml);
    scrollToBottom();
}

// Update document attachments display above input
function updateDocumentAttachments() {
    const container = document.getElementById('documentAttachments');
    if (!container) return;
    
    if (attachedDocuments.length === 0) {
        container.innerHTML = '';
        return;
    }
    
    container.innerHTML = attachedDocuments.map(doc => `
        <div class="flex items-center gap-2 bg-gray-800 border border-gray-600 rounded-lg px-3 py-2 text-sm">
            <svg class="w-4 h-4 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"></path>
            </svg>
            <span class="text-gray-300">${escapeHtml(doc.title)}</span>
            <button 
                onclick="removeDocumentAttachment(${doc.id})" 
                class="text-gray-400 hover:text-gray-200 transition-colors"
                title="Remove attachment"
            >
                <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
                </svg>
            </button>
        </div>
    `).join('');
}

// Remove document attachment
function removeDocumentAttachment(documentId) {
    attachedDocuments = attachedDocuments.filter(doc => doc.id !== documentId);
    updateDocumentAttachments();
}

// Load chat sessions from API
async function loadSessions() {
    const container = document.getElementById('sessionsList');
    const emptyState = document.getElementById('sessionsEmpty');
    const loadingState = document.getElementById('sessionsLoading');
    
    try {
        // Show loading state
        emptyState?.classList.add('hidden');
        if (loadingState) loadingState.classList.remove('hidden');
        
        const sessions = await apiFetch('/api/sessions/');
        
        // Hide loading state
        if (loadingState) loadingState.classList.add('hidden');
        
        if (sessions.length === 0) {
            container.innerHTML = '<div id="sessionsEmpty" class="text-gray-500 text-sm px-2 py-4 text-center">No sessions yet</div>';
            return;
        }
        
        emptyState?.remove();
        container.innerHTML = sessions.map(session => `
            <button 
                onclick="selectSession(${session.id})" 
                class="w-full text-left px-3 py-2 rounded-lg hover:bg-gray-700 transition-colors text-sm ${currentSessionId === session.id ? 'bg-gray-700' : ''}"
                data-session-id="${session.id}"
            >
                <div class="truncate font-medium">${escapeHtml(session.name)}</div>
                <div class="text-xs text-gray-400 mt-1">${formatDate(session.created_at)}</div>
            </button>
        `).join('');
        
        // Highlight active session if one is selected
        if (currentSessionId) {
            const activeBtn = document.querySelector(`[data-session-id="${currentSessionId}"]`);
            if (activeBtn) {
                activeBtn.classList.add('bg-gray-700');
            }
        }
    } catch (error) {
        console.error('Error loading sessions:', error);
        if (loadingState) loadingState.classList.add('hidden');
        showError('Failed to load sessions: ' + (error.message || 'Something went wrong'));
    }
}

// Select a session and load its messages
async function selectSession(sessionId) {
    await loadMessages(sessionId);
}

// Start new chat session
async function startNewChat() {
    try {
        // Clear current messages first
        clearMessages();
        
        // Create new session
        const session = await apiFetch('/api/sessions/', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                name: 'New chat'
            }),
        });

        // Check if session was created (apiFetch might return undefined if redirect occurred)
        if (!session || !session.id) {
            // If we got here, it might be an auth issue that wasn't handled
            showError('Failed to create session. Please try again.');
            return;
        }

        // Set current session
        currentSessionId = session.id;
        
        // Reload sessions list to show new session at the top
        await loadSessions();
        
        // The loadSessions function will automatically highlight the active session
        // since currentSessionId is now set
        
        // Clear the message input
        const messageInput = document.getElementById('messageInput');
        if (messageInput) {
            messageInput.value = '';
            messageInput.style.height = 'auto';
        }
    } catch (error) {
        console.error('Error creating session:', error);
        showError('Failed to create new chat: ' + (error.message || 'Something went wrong'));
    }
}

// Load messages for a session
async function loadMessages(sessionId) {
    try {
        // Set current session ID
        currentSessionId = sessionId;
        
        // Update active session highlight in sidebar
        document.querySelectorAll('[data-session-id]').forEach(btn => {
            btn.classList.remove('bg-gray-700');
        });
        const activeBtn = document.querySelector(`[data-session-id="${sessionId}"]`);
        if (activeBtn) {
            activeBtn.classList.add('bg-gray-700');
        }

        // Show loading state in messages container
        const container = document.getElementById('messagesContainer');
        container.innerHTML = '<div class="flex items-center justify-center h-full text-gray-500"><div class="text-center"><div class="w-8 h-8 border-2 border-gray-400 border-t-transparent rounded-full animate-spin mx-auto mb-2"></div><p class="text-sm">Loading messages...</p></div></div>';

        // Fetch messages for this session
        const messages = await apiFetch(`/api/sessions/${sessionId}/messages/`);
        const emptyState = document.getElementById('emptyState');
        
        // Clear current messages
        if (messages.length === 0) {
            container.innerHTML = '<div id="emptyState" class="flex items-center justify-center h-full text-gray-500"><div class="text-center"><p class="text-lg mb-2">No messages yet</p><p class="text-sm">Start a conversation</p></div></div>';
            // Clear attached documents when loading empty session
            attachedDocuments = [];
            updateDocumentAttachments();
        } else {
            emptyState?.remove();
            container.innerHTML = messages.map(msg => renderMessage(msg)).join('');
            
            // Scroll to bottom
            scrollToBottom();
        }
        
        // Clear the message input
        const messageInput = document.getElementById('messageInput');
        if (messageInput) {
            messageInput.value = '';
            messageInput.style.height = 'auto';
        }
    } catch (error) {
        console.error('Error loading messages:', error);
        const container = document.getElementById('messagesContainer');
        container.innerHTML = '<div class="flex items-center justify-center h-full text-gray-500"><div class="text-center"><p class="text-lg mb-2 text-red-400">Failed to load messages</p><p class="text-sm">' + escapeHtml(error.message || 'Something went wrong') + '</p></div></div>';
        showError('Failed to load messages: ' + (error.message || 'Something went wrong'));
    }
}

// Render a single message
function renderMessage(message) {
    const isUser = message.role === 'user';
    const avatarBg = isUser ? 'bg-green-600' : 'bg-purple-600';
    const avatarIcon = isUser ? `
        <svg class="w-5 h-5 text-white" fill="currentColor" viewBox="0 0 20 20">
            <path fill-rule="evenodd" d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z" clip-rule="evenodd"></path>
        </svg>
    ` : `
        <svg class="w-5 h-5 text-white" fill="currentColor" viewBox="0 0 20 20">
            <path d="M2 5a2 2 0 012-2h7a2 2 0 012 2v4a2 2 0 01-2 2H9l-3 3v-3H4a2 2 0 01-2-2V5z"></path>
            <path d="M15 7v2a4 4 0 01-4 4H9.828l-1.766 1.767c.28.149.599.233.938.233h2l3 3v-3h2a2 2 0 002-2V9a2 2 0 00-2-2h-1z"></path>
        </svg>
    `;
    
    return `
        <div class="flex items-start gap-4 max-w-3xl mx-auto ${isUser ? 'flex-row-reverse' : ''}">
            <div class="w-8 h-8 rounded-full ${avatarBg} flex items-center justify-center flex-shrink-0">
                ${avatarIcon}
            </div>
            <div class="flex-1 bg-gray-800 rounded-lg p-4">
                <p class="text-gray-100 whitespace-pre-wrap">${escapeHtml(message.content)}</p>
                <p class="text-xs text-gray-400 mt-2">${formatDate(message.created_at)}</p>
            </div>
        </div>
    `;
}

// Clear messages container
function clearMessages() {
    const container = document.getElementById('messagesContainer');
    container.innerHTML = '<div id="emptyState" class="flex items-center justify-center h-full text-gray-500"><div class="text-center"><p class="text-lg mb-2">No messages yet</p><p class="text-sm">Start a conversation</p></div></div>';
    currentSessionId = null;
    attachedDocuments = []; // Clear attached documents when clearing messages
    updateDocumentAttachments();
}

// Send message to chat API
async function sendMessage(messageText) {
    if (!messageText || !messageText.trim()) {
        return;
    }

    const container = document.getElementById('messagesContainer');
    const emptyState = document.getElementById('emptyState');
    const sendBtn = document.getElementById('sendBtn');
    const sendIcon = document.getElementById('sendIcon');
    const sendBtnText = document.getElementById('sendBtnText');
    const sendSpinner = document.getElementById('sendSpinner');
    const messageInput = document.getElementById('messageInput');
    
    // Disable send button and input immediately
    sendBtn.disabled = true;
    messageInput.disabled = true;
    sendIcon.classList.add('hidden');
    sendSpinner.classList.remove('hidden');
    sendBtnText.textContent = 'Sending...';

    // If no session exists, create one automatically
    if (!currentSessionId) {
        try {
            sendBtnText.textContent = 'Creating session...';
            
            // Create a new session automatically
            const session = await apiFetch('/api/sessions/', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    name: 'New chat'
                }),
            });

            if (!session || !session.id) {
                showError('Failed to create session. Please try again.');
                // Re-enable controls
                sendBtn.disabled = false;
                messageInput.disabled = false;
                sendIcon.classList.remove('hidden');
                sendSpinner.classList.add('hidden');
                sendBtnText.textContent = 'Send';
                return;
            }

            // Set current session
            currentSessionId = session.id;
            
            // Reload sessions list to show new session
            await loadSessions();
            
            // Clear messages container to show we're starting fresh
            if (emptyState) {
                emptyState.remove();
            }
            
            sendBtnText.textContent = 'Sending...';
        } catch (error) {
            console.error('Error creating session:', error);
            showError('Failed to create session: ' + (error.message || 'Something went wrong'));
            // Re-enable controls
            sendBtn.disabled = false;
            messageInput.disabled = false;
            sendIcon.classList.remove('hidden');
            sendSpinner.classList.add('hidden');
            sendBtnText.textContent = 'Send';
            return;
        }
    }
    
    // Remove empty state if present
    if (emptyState) {
        emptyState.remove();
    }

    // Immediately add user message to UI
    const userMessageHtml = renderMessage({
        role: 'user',
        content: messageText,
        created_at: new Date().toISOString()
    });
    container.insertAdjacentHTML('beforeend', userMessageHtml);
    
    // Show typing indicator
    const typingIndicator = document.getElementById('typingIndicator');
    typingIndicator.classList.remove('hidden');
    
    // Scroll to bottom
    scrollToBottom();

    try {
        // Call chat API
        const response = await apiFetch('/api/chat/', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                session_id: currentSessionId,
                message: messageText
            }),
        });

        // Hide typing indicator
        typingIndicator.classList.add('hidden');

        // Add assistant message to UI
        const assistantMessageHtml = renderMessage({
            role: 'assistant',
            content: response.assistant_message,
            created_at: new Date().toISOString()
        });
        container.insertAdjacentHTML('beforeend', assistantMessageHtml);

        // Scroll to bottom
        scrollToBottom();

        // Reload messages to ensure sync (optional, but ensures consistency)
        await loadMessages(currentSessionId);

    } catch (error) {
        // Hide typing indicator on error
        typingIndicator.classList.add('hidden');
        
        console.error('Error sending message:', error);
        showError('Failed to send message: ' + (error.message || 'Something went wrong'));
        
        // Optionally show error message in chat
        const errorMessageHtml = renderMessage({
            role: 'assistant',
            content: 'Sorry, I encountered an error. Please try again.',
            created_at: new Date().toISOString()
        });
        container.insertAdjacentHTML('beforeend', errorMessageHtml);
        scrollToBottom();
    } finally {
        // Re-enable send button and input
        sendBtn.disabled = false;
        messageInput.disabled = false;
        sendIcon.classList.remove('hidden');
        sendSpinner.classList.add('hidden');
        sendBtnText.textContent = 'Send';
        
        // Clear input and focus
        messageInput.value = '';
        messageInput.style.height = 'auto';
        messageInput.focus();
    }
}

// Utility functions
function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function formatDate(dateString) {
    const date = new Date(dateString);
    const now = new Date();
    const diffMs = now - date;
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    
    return date.toLocaleDateString();
}

// Auto-resize textarea
function autoResize(textarea) {
    textarea.style.height = 'auto';
    textarea.style.height = textarea.scrollHeight + 'px';
}

// Handle form submission
function handleSendMessage(event) {
    event.preventDefault();
    const input = document.getElementById('messageInput');
    const message = input.value.trim();
    if (message) {
        sendMessage(message);
        input.value = '';
        input.style.height = 'auto';
    }
}

// Verify CSRF token is available
function verifyCSRFToken() {
    const token = getCSRFToken();
    if (!token || token === '') {
        console.warn('CSRF token not available. Page may need to be refreshed.');
        return false;
    }
    return true;
}

// Initialize on page load
window.addEventListener('DOMContentLoaded', function() {
    // Verify CSRF token is available
    if (!verifyCSRFToken()) {
        console.error('CSRF token verification failed. Please refresh the page.');
    }
    
    loadSessions();
    loadDocuments();
    
    // Setup chat area file input
    const chatUploadBtn = document.getElementById('chatUploadBtn');
    if (chatUploadBtn) {
        chatUploadBtn.addEventListener('click', function(e) {
            e.preventDefault();
            e.stopPropagation();
            const chatFileInput = document.getElementById('chatFileInput');
            if (chatFileInput) {
                chatFileInput.click();
            }
        });
    }
    
    const chatFileInput = document.getElementById('chatFileInput');
    if (chatFileInput) {
        chatFileInput.addEventListener('change', function(e) {
            if (e.target.files.length > 0) {
                uploadDocument(e.target.files[0]);
            }
        });
    }
});
