import { useState, useEffect, useRef } from 'react';
import { X, Minimize2, Maximize2, Send, MessageSquare } from 'lucide-react';
import 'amazon-connect-chatjs';
import { AWS_CONFIG } from '../config';

function ChatWidget({ isOpen, onClose, chatSession, deviceContext }) {
  const [messages, setMessages] = useState([]);
  const [inputMessage, setInputMessage] = useState('');
  const [isMinimized, setIsMinimized] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState('connecting');
  const [isTyping, setIsTyping] = useState(false);
  const messagesEndRef = useRef(null);
  const chatSessionRef = useRef(null);

  useEffect(() => {
    if (isOpen && chatSession && !chatSessionRef.current) {
      initializeChat();
    }

    return () => {
      // Cleanup on unmount
      if (chatSessionRef.current) {
        try {
          chatSessionRef.current.disconnectParticipant();
        } catch (error) {
          console.error('Error disconnecting chat:', error);
        }
      }
    };
  }, [isOpen, chatSession]);

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const initializeChat = async () => {
    try {
      setConnectionStatus('connecting');
      
      // Check if we have the required credentials
      if (!chatSession.participantToken || !chatSession.connectionCredentials) {
        throw new Error('Missing chat credentials');
      }

      // Initialize the chat session
      const session = window.connect.ChatSession.create({
        chatDetails: {
          contactId: chatSession.contactId,
          participantId: chatSession.participantId,
          participantToken: chatSession.participantToken,
        },
        type: 'CUSTOMER',
        options: {
          region: AWS_CONFIG.region,
        },
      });

      chatSessionRef.current = session;

      // Connect to the chat
      await session.connect({
        metadata: {
          username: `Customer - ${deviceContext?.deviceId || 'Unknown'}`,
        },
      });

      setConnectionStatus('connected');

      // Add welcome message
      addSystemMessage('Connected to support. An agent will be with you shortly.');
      
      // Add device context as initial message
      if (deviceContext) {
        addSystemMessage(
          `Device: ${deviceContext.deviceId}\n` +
          `Status: ${deviceContext.operational_state}\n` +
          `Location: ${deviceContext.location?.building} - Floor ${deviceContext.location?.floor}\n` +
          `Active Alerts: ${deviceContext.active_alerts || 0}`
        );
      }

      // Set up event listeners
      session.onMessage((event) => {
        const message = event.data;
        if (message.Type === 'MESSAGE' || message.Type === 'TEXT') {
          addMessage({
            id: message.Id || Date.now(),
            text: message.Content || message.ContentType,
            sender: message.ParticipantRole === 'AGENT' ? 'agent' : 'customer',
            timestamp: new Date(message.AbsoluteTime || Date.now()),
            displayName: message.DisplayName || (message.ParticipantRole === 'AGENT' ? 'Agent' : 'You'),
          });
        }
      });

      session.onTyping((event) => {
        if (event.data.ParticipantRole === 'AGENT') {
          setIsTyping(true);
          setTimeout(() => setIsTyping(false), 3000);
        }
      });

      session.onConnectionBroken(() => {
        setConnectionStatus('disconnected');
        addSystemMessage('Connection lost. Please refresh to reconnect.');
      });

      session.onEnded(() => {
        setConnectionStatus('ended');
        addSystemMessage('Chat session has ended.');
      });

    } catch (error) {
      console.error('Error initializing chat:', error);
      setConnectionStatus('error');
      addSystemMessage(`Failed to connect: ${error.message}`);
    }
  };

  const addMessage = (message) => {
    setMessages((prev) => [...prev, message]);
  };

  const addSystemMessage = (text) => {
    addMessage({
      id: Date.now(),
      text,
      sender: 'system',
      timestamp: new Date(),
    });
  };

  const sendMessage = async () => {
    if (!inputMessage.trim() || !chatSessionRef.current) return;

    try {
      await chatSessionRef.current.sendMessage({
        contentType: 'text/plain',
        message: inputMessage,
      });

      // Don't add message to UI immediately - it will come back through onMessage event
      setInputMessage('');
    } catch (error) {
      console.error('Error sending message:', error);
      addSystemMessage('Failed to send message. Please try again.');
    }
  };

  const handleKeyPress = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className={`fixed bottom-4 right-4 bg-white rounded-lg shadow-2xl border border-gray-200 z-50 flex flex-col ${
        isMinimized ? 'w-80 h-16' : 'w-96 h-[600px]'
      }`}
      style={{ maxHeight: '90vh' }}
    >
      {/* Header */}
      <div className="bg-blue-600 text-white px-4 py-3 rounded-t-lg flex items-center justify-between">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-5 w-5" />
          <div>
            <h3 className="font-semibold text-sm">Customer Support</h3>
            <p className="text-xs opacity-90">
              {connectionStatus === 'connected' && 'Connected'}
              {connectionStatus === 'connecting' && 'Connecting...'}
              {connectionStatus === 'disconnected' && 'Disconnected'}
              {connectionStatus === 'ended' && 'Session Ended'}
              {connectionStatus === 'error' && 'Connection Error'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setIsMinimized(!isMinimized)}
            className="text-white hover:bg-blue-700 p-1 rounded"
          >
            {isMinimized ? <Maximize2 className="h-4 w-4" /> : <Minimize2 className="h-4 w-4" />}
          </button>
          <button
            onClick={onClose}
            className="text-white hover:bg-blue-700 p-1 rounded"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {!isMinimized && (
        <>
          {/* Messages Container */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-gray-50">
            {messages.map((message) => (
              <div
                key={message.id}
                className={`flex ${
                  message.sender === 'customer' ? 'justify-end' : 'justify-start'
                }`}
              >
                <div
                  className={`max-w-[75%] rounded-lg px-4 py-2 ${
                    message.sender === 'customer'
                      ? 'bg-blue-600 text-white'
                      : message.sender === 'agent'
                      ? 'bg-white border border-gray-200 text-gray-900'
                      : 'bg-gray-200 text-gray-700 text-sm italic'
                  }`}
                >
                  {(message.sender === 'agent' || message.sender === 'customer') && (
                    <p className="text-xs font-semibold mb-1 opacity-75">
                      {message.displayName}
                    </p>
                  )}
                  <p className="whitespace-pre-wrap break-words">{message.text}</p>
                  <p
                    className={`text-xs mt-1 ${
                      message.sender === 'customer'
                        ? 'text-blue-100'
                        : message.sender === 'agent'
                        ? 'text-gray-500'
                        : 'text-gray-600'
                    }`}
                  >
                    {message.timestamp.toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </p>
                </div>
              </div>
            ))}

            {isTyping && (
              <div className="flex justify-start">
                <div className="bg-white border border-gray-200 rounded-lg px-4 py-2">
                  <div className="flex gap-1">
                    <span className="w-2 h-2 bg-gray-400 rounded-full animate-bounce"></span>
                    <span
                      className="w-2 h-2 bg-gray-400 rounded-full animate-bounce"
                      style={{ animationDelay: '0.1s' }}
                    ></span>
                    <span
                      className="w-2 h-2 bg-gray-400 rounded-full animate-bounce"
                      style={{ animationDelay: '0.2s' }}
                    ></span>
                  </div>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Input Area */}
          <div className="border-t border-gray-200 p-3 bg-white rounded-b-lg">
            <div className="flex gap-2">
              <input
                type="text"
                value={inputMessage}
                onChange={(e) => setInputMessage(e.target.value)}
                onKeyPress={handleKeyPress}
                placeholder="Type your message..."
                disabled={connectionStatus !== 'connected'}
                className="flex-1 px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-100 disabled:cursor-not-allowed"
              />
              <button
                onClick={sendMessage}
                disabled={!inputMessage.trim() || connectionStatus !== 'connected'}
                className="bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed transition-colors flex items-center gap-2"
              >
                <Send className="h-4 w-4" />
              </button>
            </div>
            {connectionStatus !== 'connected' && (
              <p className="text-xs text-gray-500 mt-2">
                {connectionStatus === 'connecting' && 'Connecting to support...'}
                {connectionStatus === 'disconnected' && 'Connection lost'}
                {connectionStatus === 'ended' && 'Chat session has ended'}
                {connectionStatus === 'error' && 'Connection error'}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export default ChatWidget;
