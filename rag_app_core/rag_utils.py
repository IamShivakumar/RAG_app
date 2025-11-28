"""
RAG utilities for document indexing and vector store management.
"""
import os
import logging
from pathlib import Path
from typing import List, Optional
from django.conf import settings
from langchain_community.document_loaders import PyPDFLoader, TextLoader
from langchain.text_splitter import RecursiveCharacterTextSplitter
from langchain_openai import OpenAIEmbeddings
from langchain_community.vectorstores import Chroma
from langchain.schema import Document

logger = logging.getLogger(__name__)


def get_vectorstore_path(user_id, document_id):
    """
    Get the vector store path for a specific user and document.
    
    Args:
        user_id: The user's ID
        document_id: The document's ID
        
    Returns:
        Path object pointing to the vector store directory
    """
    base_dir = Path(settings.BASE_DIR)
    vector_store_dir = base_dir / 'vector_store' / str(user_id) / str(document_id)
    return vector_store_dir


def index_document(document):
    """
    Index a document by loading, splitting, embedding, and storing in ChromaDB.
    
    Args:
        document: Document model instance
        
    Returns:
        bool: True if successful, False otherwise
    """
    try:
        # Get file path
        file_path = document.file.path
        
        # Check if file exists
        if not os.path.exists(file_path):
            logger.error(f"File not found: {file_path}")
            return False
        
        # Detect file type and load content
        file_extension = os.path.splitext(file_path)[1].lower()
        
        if file_extension == '.pdf':
            loader = PyPDFLoader(file_path)
            documents = loader.load()
        elif file_extension == '.txt':
            loader = TextLoader(file_path, encoding='utf-8')
            documents = loader.load()
        else:
            logger.warning(f"Unsupported file type: {file_extension}. Trying as text file.")
            # Try to load as text file
            try:
                loader = TextLoader(file_path, encoding='utf-8')
                documents = loader.load()
            except Exception as e:
                logger.error(f"Failed to load file as text: {e}")
                return False
        
        if not documents:
            logger.warning(f"No content extracted from document {document.id}")
            return False
        
        # Split documents into chunks
        text_splitter = RecursiveCharacterTextSplitter(
            chunk_size=800,
            chunk_overlap=100,
            length_function=len,
        )
        chunks = text_splitter.split_documents(documents)
        
        if not chunks:
            logger.warning(f"No chunks created from document {document.id}")
            return False
        
        logger.info(f"Created {len(chunks)} chunks from document {document.id}")
        
        # Get vector store path
        vectorstore_path = get_vectorstore_path(document.user.id, document.id)
        
        # Create directory if it doesn't exist
        vectorstore_path.mkdir(parents=True, exist_ok=True)
        
        # Check if OpenAI API key is configured
        if not settings.OPENAI_API_KEY:
            logger.error("OpenAI API key is not configured")
            return False
        
        # Create embeddings
        embeddings = OpenAIEmbeddings(openai_api_key=settings.OPENAI_API_KEY)
        
        # Create or update Chroma vector store
        # If vector store already exists, it will be updated
        vectorstore = Chroma.from_documents(
            documents=chunks,
            embedding=embeddings,
            persist_directory=str(vectorstore_path),
        )
        
        # Persist the vector store
        vectorstore.persist()
        
        logger.info(f"Successfully indexed document {document.id} at {vectorstore_path}")
        return True
        
    except Exception as e:
        logger.error(f"Error indexing document {document.id}: {str(e)}", exc_info=True)
        return False


class UserRetriever:
    """
    A retriever that aggregates results from all of a user's document vector stores.
    """
    def __init__(self, user, k=4):
        """
        Initialize retriever for a user.
        
        Args:
            user: Django User instance
            k: Number of top chunks to retrieve
        """
        self.user = user
        self.k = k
        self.vectorstores = []
        self.embeddings = None
        
        # Initialize embeddings
        if settings.OPENAI_API_KEY:
            self.embeddings = OpenAIEmbeddings(openai_api_key=settings.OPENAI_API_KEY)
            self._load_vectorstores()
    
    def _load_vectorstores(self):
        """Load all vector stores for this user's documents."""
        from .models import Document
        
        documents = Document.objects.filter(user=self.user)
        
        for doc in documents:
            vectorstore_path = get_vectorstore_path(self.user.id, doc.id)
            
            # Check if vector store exists
            if vectorstore_path.exists() and any(vectorstore_path.iterdir()):
                try:
                    vectorstore = Chroma(
                        persist_directory=str(vectorstore_path),
                        embedding_function=self.embeddings
                    )
                    self.vectorstores.append(vectorstore)
                    logger.debug(f"Loaded vector store for document {doc.id}")
                except Exception as e:
                    logger.warning(f"Failed to load vector store for document {doc.id}: {e}")
    
    def retrieve(self, query: str) -> List[Document]:
        """
        Retrieve top-k relevant chunks from all user's documents.
        
        Args:
            query: The search query
            
        Returns:
            List of Document objects (chunks) sorted by relevance
        """
        if not self.vectorstores:
            return []
        
        all_results = []
        
        # Retrieve from each vector store
        for vectorstore in self.vectorstores:
            try:
                # Get more results from each store, then we'll merge and rank
                results = vectorstore.similarity_search_with_score(query, k=self.k)
                all_results.extend(results)
            except Exception as e:
                logger.warning(f"Error retrieving from vector store: {e}")
                continue
        
        if not all_results:
            return []
        
        # Sort by score (lower score = more similar)
        all_results.sort(key=lambda x: x[1])
        
        # Take top k and return just the documents
        top_results = all_results[:self.k]
        return [doc for doc, score in top_results]


def get_user_retriever(user, k=4):
    """
    Get a retriever for all of a user's documents.
    
    Args:
        user: Django User instance
        k: Number of top chunks to retrieve (default: 4)
        
    Returns:
        UserRetriever instance, or None if no documents/vector stores exist
    """
    try:
        retriever = UserRetriever(user, k=k)
        if retriever.vectorstores:
            return retriever
        return None
    except Exception as e:
        logger.error(f"Error creating user retriever: {e}", exc_info=True)
        return None

