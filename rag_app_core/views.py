from django.shortcuts import render, redirect
from django.contrib.auth import login, logout, authenticate
from django.contrib.auth.decorators import login_required
from django.contrib import messages
from django.views.decorators.http import require_http_methods
from django.views.decorators.csrf import ensure_csrf_cookie
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from django.shortcuts import get_object_or_404
from django.conf import settings
import logging
from .models import Document, ChatSession, Message
from .serializers import DocumentSerializer, ChatSessionSerializer, MessageSerializer
from django.contrib.auth.forms import AuthenticationForm
from llama_index.llms.openai import OpenAI
from llama_index.core.types import ChatMessage, MessageRole
from .rag_utils import index_document, get_user_retriever

logger = logging.getLogger(__name__)


# Create your views here.
from django.http import HttpResponse

@login_required
@ensure_csrf_cookie
def home(request):
    """Render the main chat interface."""
    return render(request, 'index.html')

@require_http_methods(["GET", "POST"])
def login_view(request):
    """Handle user login."""
    if request.user.is_authenticated:
        return redirect('home')
    
    if request.method == 'POST':
        form = AuthenticationForm(request, data=request.POST)
        if form.is_valid():
            username = form.cleaned_data.get('username')
            password = form.cleaned_data.get('password')
            user = authenticate(username=username, password=password)
            if user is not None:
                login(request, user)
                next_url = request.POST.get('next') or request.GET.get('next', '/')
                return redirect(next_url)
        else:
            messages.error(request, 'Invalid username or password.')
    else:
        form = AuthenticationForm()
    
    next_url = request.GET.get('next', '')
    return render(request, 'login.html', {'form': form, 'next': next_url})

@login_required
def logout_view(request):
    """Handle user logout."""
    logout(request)
    messages.success(request, 'You have been logged out successfully.')
    return redirect('login')

class HealthCheckView(APIView):
    """
    Simple health check endpoint.
    """
    def get(self, request):
        return Response({"status": "ok"}, status=status.HTTP_200_OK)


class DocumentListCreateView(APIView):
    """
    POST /api/documents/ - Upload a document
    GET /api/documents/ - List current user's documents
    """
    permission_classes = [IsAuthenticated]

    def post(self, request):
        """Upload a new document."""
        serializer = DocumentSerializer(data=request.data)
        if serializer.is_valid():
            document = serializer.save(user=request.user)
            
            # Index the document for RAG (non-blocking, logs errors but doesn't fail upload)
            try:
                indexing_success = index_document(document)
                if not indexing_success:
                    logger.warning(f"Document {document.id} uploaded but indexing failed")
            except Exception as e:
                logger.error(f"Error during document indexing for {document.id}: {str(e)}", exc_info=True)
                # Continue anyway - document is saved, indexing can be retried later
            
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def get(self, request):
        """List all documents for the current user."""
        documents = Document.objects.filter(user=request.user)
        serializer = DocumentSerializer(documents, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class ChatSessionListCreateView(APIView):
    """
    POST /api/sessions/ - Create a new chat session
    GET /api/sessions/ - List current user's chat sessions
    """
    permission_classes = [IsAuthenticated]

    def post(self, request):
        """Create a new chat session."""
        serializer = ChatSessionSerializer(data=request.data)
        if serializer.is_valid():
            serializer.save(user=request.user)
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def get(self, request):
        """List all chat sessions for the current user."""
        sessions = ChatSession.objects.filter(user=request.user).order_by('-created_at')
        serializer = ChatSessionSerializer(sessions, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class SessionMessagesListView(APIView):
    """
    GET /api/sessions/<id>/messages/ - List messages for a specific session
    """
    permission_classes = [IsAuthenticated]

    def get(self, request, session_id):
        """List all messages for a specific chat session."""
        # Ensure the session belongs to the current user
        session = get_object_or_404(ChatSession, id=session_id, user=request.user)
        messages = Message.objects.filter(session=session)
        serializer = MessageSerializer(messages, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK)


class ChatAPIView(APIView):
    """
    POST /api/chat/ - Send a message and get AI response
    """
    permission_classes = [IsAuthenticated]

    def post(self, request):
        """Process chat message and return AI response."""
        session_id = request.data.get('session_id')
        user_message = request.data.get('message', '').strip()

        if not session_id:
            return Response(
                {'error': 'session_id is required'},
                status=status.HTTP_400_BAD_REQUEST
            )

        if not user_message:
            return Response(
                {'error': 'message cannot be empty'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Verify session belongs to current user
        session = get_object_or_404(ChatSession, id=session_id, user=request.user)

        # Check if OpenAI API key is configured
        if not settings.OPENAI_API_KEY or settings.OPENAI_API_KEY.strip() == '':
            return Response(
                {'error': 'OpenAI API key is not configured. Please set the OPENAI_API_KEY environment variable.'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

        try:
            # Create user message
            user_msg = Message.objects.create(
                session=session,
                role='user',
                content=user_message
            )

            # Fetch previous messages for context (excluding the one we just created)
            previous_messages = Message.objects.filter(
                session=session
            ).exclude(id=user_msg.id).order_by('created_at')
            
            # Try to retrieve relevant context from user's documents
            retriever = get_user_retriever(request.user, k=4)
            retrieved_chunks = []
            
            if retriever:
                try:
                    retrieved_chunks = retriever.retrieve(user_message)
                    logger.info(f"Retrieved {len(retrieved_chunks)} chunks for user {request.user.id}")
                except Exception as e:
                    logger.warning(f"Error retrieving chunks: {e}")
                    retrieved_chunks = []
            
            # Build conversation history for LlamaIndex
            conversation_history = []
            
            # Build system message with context if available
            if retrieved_chunks:
                # Concatenate retrieved chunks into context
                context_text = "\n\n".join([chunk.text for chunk in retrieved_chunks])
                
                system_prompt = """You are an assistant that answers questions using ONLY the given context from the user's documents. 
If the context does not contain enough information to answer the question, say "I don't have enough information in the provided documents to answer this question."

Context from documents:
{context}""".format(context=context_text)
                
                conversation_history.append(ChatMessage(role=MessageRole.SYSTEM, content=system_prompt))
            else:
                # Fall back to generic assistant if no documents
                conversation_history.append(ChatMessage(role=MessageRole.SYSTEM, content="You are a helpful AI assistant."))
            
            # Add previous messages
            for msg in previous_messages:
                if msg.role == 'user':
                    conversation_history.append(ChatMessage(role=MessageRole.USER, content=msg.content))
                elif msg.role == 'assistant':
                    conversation_history.append(ChatMessage(role=MessageRole.ASSISTANT, content=msg.content))
            
            # Add the current user message
            conversation_history.append(ChatMessage(role=MessageRole.USER, content=user_message))

            # Initialize OpenAI LLM
            llm = OpenAI(
                model="gpt-3.5-turbo",
                temperature=0.7,
                api_key=settings.OPENAI_API_KEY
            )

            # Get AI response
            response = llm.chat(conversation_history)
            # Handle different response formats
            if hasattr(response, 'message') and hasattr(response.message, 'content'):
                assistant_content = response.message.content
            elif hasattr(response, 'content'):
                assistant_content = response.content
            else:
                assistant_content = str(response)

            # Create assistant message
            assistant_msg = Message.objects.create(
                session=session,
                role='assistant',
                content=assistant_content
            )

            return Response({
                'assistant_message': assistant_content
            }, status=status.HTTP_200_OK)

        except Exception as e:
            return Response(
                {'error': f'Error processing chat: {str(e)}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )

