"""
RAG utilities for document indexing and vector store management using LlamaIndex.
"""
import os
import logging
from pathlib import Path
from typing import List, Optional
from django.conf import settings

from llama_index.core import VectorStoreIndex, StorageContext, Document
from llama_index.core.node_parser import SentenceSplitter
from llama_index.embeddings.openai import OpenAIEmbedding
from llama_index.vector_stores.chroma import ChromaVectorStore
import chromadb
from pypdf import PdfReader as PyPDFReader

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
    Index a document by loading, splitting, embedding, and storing in ChromaDB using LlamaIndex.
    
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
        
        # Check if OpenAI API key is configured
        if not settings.OPENAI_API_KEY:
            logger.error("OpenAI API key is not configured")
            return False
        
        # Detect file type and load content
        file_extension = os.path.splitext(file_path)[1].lower()
        
        # Load documents
        documents = []
        if file_extension == '.pdf':
            # Read PDF using PyPDF
            pdf_reader = PyPDFReader(file_path)
            text_content = ""
            for page in pdf_reader.pages:
                text_content += page.extract_text() + "\n"
            if text_content.strip():
                documents = [Document(text=text_content)]
            else:
                logger.warning(f"No text extracted from PDF {file_path}")
                return False
        elif file_extension == '.txt':
            # For text files, read directly
            with open(file_path, 'r', encoding='utf-8') as f:
                content = f.read()
                documents = [Document(text=content)]
        else:
            logger.warning(f"Unsupported file type: {file_extension}. Trying as text file.")
            try:
                with open(file_path, 'r', encoding='utf-8') as f:
                    content = f.read()
                    documents = [Document(text=content)]
            except Exception as e:
                logger.error(f"Failed to load file as text: {e}")
                return False
        
        if not documents:
            logger.warning(f"No content extracted from document {document.id}")
            return False
        
        # Create text splitter
        text_splitter = SentenceSplitter(
            chunk_size=800,
            chunk_overlap=100,
        )
        
        # Split documents into nodes
        nodes = text_splitter.get_nodes_from_documents(documents)
        
        if not nodes:
            logger.warning(f"No nodes created from document {document.id}")
            return False
        
        logger.info(f"Created {len(nodes)} nodes from document {document.id}")
        
        # Get vector store path
        vectorstore_path = get_vectorstore_path(document.user.id, document.id)
        
        # Create directory if it doesn't exist
        vectorstore_path.mkdir(parents=True, exist_ok=True)
        
        # Create embeddings
        embed_model = OpenAIEmbedding(api_key=settings.OPENAI_API_KEY)
        
        # Initialize ChromaDB client and collection
        chroma_client = chromadb.PersistentClient(path=str(vectorstore_path))
        collection_name = f"document_{document.id}"
        
        # Get or create collection
        try:
            chroma_collection = chroma_client.get_or_create_collection(
                name=collection_name
            )
        except Exception as e:
            logger.error(f"Error creating ChromaDB collection: {e}")
            return False
        
        # Create ChromaVectorStore
        vector_store = ChromaVectorStore(chroma_collection=chroma_collection)
        
        # Create storage context
        storage_context = StorageContext.from_defaults(vector_store=vector_store)
        
        # Create index from nodes
        index = VectorStoreIndex(
            nodes=nodes,
            storage_context=storage_context,
            embed_model=embed_model
        )
        
        # Persist is handled automatically by ChromaDB's persistent client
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
        self.indexes = []
        self.embed_model = None
        
        # Initialize embeddings
        if settings.OPENAI_API_KEY:
            self.embed_model = OpenAIEmbedding(api_key=settings.OPENAI_API_KEY)
            self._load_indexes()
    
    def _load_indexes(self):
        """Load all vector store indexes for this user's documents."""
        from .models import Document
        
        documents = Document.objects.filter(user=self.user)
        
        for doc in documents:
            vectorstore_path = get_vectorstore_path(self.user.id, doc.id)
            
            # Check if vector store exists
            if vectorstore_path.exists() and any(vectorstore_path.iterdir()):
                try:
                    # Initialize ChromaDB client
                    chroma_client = chromadb.PersistentClient(path=str(vectorstore_path))
                    collection_name = f"document_{doc.id}"
                    
                    # Get collection
                    try:
                        chroma_collection = chroma_client.get_collection(name=collection_name)
                    except Exception:
                        logger.warning(f"Collection {collection_name} not found for document {doc.id}")
                        continue
                    
                    # Create ChromaVectorStore
                    vector_store = ChromaVectorStore(chroma_collection=chroma_collection)
                    
                    # Create storage context
                    storage_context = StorageContext.from_defaults(vector_store=vector_store)
                    
                    # Load index
                    index = VectorStoreIndex.from_vector_store(
                        vector_store=vector_store,
                        embed_model=self.embed_model
                    )
                    
                    self.indexes.append(index)
                    logger.debug(f"Loaded vector store index for document {doc.id}")
                except Exception as e:
                    logger.warning(f"Failed to load vector store index for document {doc.id}: {e}")
    
    def retrieve(self, query: str) -> List[Document]:
        """
        Retrieve top-k relevant chunks from all user's documents.
        
        Args:
            query: The search query
            
        Returns:
            List of Document objects (chunks) sorted by relevance
        """
        if not self.indexes:
            return []
        
        all_results = []
        
        # Retrieve from each index
        for index in self.indexes:
            try:
                # Create retriever from index
                retriever = index.as_retriever(similarity_top_k=self.k)
                
                # Retrieve nodes
                nodes = retriever.retrieve(query)
                
                # Convert nodes to Document objects with scores
                for node in nodes:
                    # Create a Document-like object with text and metadata
                    doc = Document(
                        text=node.text,
                        metadata=node.metadata
                    )
                    # Store score if available
                    score = getattr(node, 'score', None)
                    all_results.append((doc, score if score is not None else 1.0))
            except Exception as e:
                logger.warning(f"Error retrieving from index: {e}")
                continue
        
        if not all_results:
            return []
        
        # Sort by score (lower score = more similar, but LlamaIndex uses higher score = more similar)
        # So we'll sort in reverse order
        all_results.sort(key=lambda x: x[1] if x[1] is not None else 0.0, reverse=True)
        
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
        if retriever.indexes:
            return retriever
        return None
    except Exception as e:
        logger.error(f"Error creating user retriever: {e}", exc_info=True)
        return None
