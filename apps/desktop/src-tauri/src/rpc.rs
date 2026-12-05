//! Bounded-timeout, loopback-first JSON-RPC 2.0 transport for the desktop daemon.
//!
//! This module deliberately depends only on `std` and `serde_json`, both of
//! which the desktop crate already declares, so it can be compiled without a
//! manifest change owned by another task. It provides:
//!
//! * typed JSON-RPC request/response envelopes with protocol-version checks,
//! * HTTP status to JSON-RPC error-code mapping,
//! * bounded request timeouts and cooperative cancellation,
//! * typed transport errors with request metadata,
//! * a loopback-only endpoint guard that also verifies resolved IP addresses,
//! * a server dispatcher with per-request timeout and cancellation.

use serde_json::{Map, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

/// JSON-RPC 2.0 protocol version.
pub const JSON_RPC_VERSION: &str = "2.0";

/// MW-DX RPC protocol version.
pub const RPC_PROTOCOL_VERSION: &str = "2025.12";

/// Default bounded RPC timeout in milliseconds.
pub const DEFAULT_RPC_TIMEOUT_MS: u64 = 5_000;

/// Maximum time spent in a single socket read before the deadline is rechecked.
const SOCKET_POLL_INTERVAL_MS: u64 = 25;

/// JSON-RPC 2.0 request.
#[derive(Debug, Clone, PartialEq)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    pub id: Option<Value>,
    pub method: String,
    pub params: Option<Value>,
}

impl JsonRpcRequest {
    /// Validate and build a request from parsed JSON.
    pub fn from_value(value: &Value) -> Result<Self, JsonRpcError> {
        let object = expect_object(value).map_err(invalid_request)?;
        let jsonrpc = object
            .get("jsonrpc")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid_request("jsonrpc must be a string"))?;
        if jsonrpc != JSON_RPC_VERSION {
            return Err(invalid_request("jsonrpc must be \"2.0\""));
        }
        let method = object
            .get("method")
            .and_then(Value::as_str)
            .ok_or_else(|| invalid_request("method must be a string"))?;
        if method.is_empty() {
            return Err(invalid_request("method must not be empty"));
        }
        let id = match object.get("id") {
            None | Some(Value::Null) => None,
            Some(Value::String(_)) | Some(Value::Number(_)) => object.get("id").cloned(),
            Some(_) => return Err(invalid_request("id must be a string, number, or null")),
        };
        Ok(Self {
            jsonrpc: jsonrpc.to_string(),
            id,
            method: method.to_string(),
            params: object.get("params").cloned(),
        })
    }

    /// Serialize the request into the wire format.
    pub fn to_value(&self) -> Value {
        let mut object = Map::new();
        object.insert("jsonrpc".to_string(), Value::String(self.jsonrpc.clone()));
        object.insert("id".to_string(), self.id.clone().unwrap_or(Value::Null));
        object.insert("method".to_string(), Value::String(self.method.clone()));
        if let Some(params) = &self.params {
            object.insert("params".to_string(), params.clone());
        }
        Value::Object(object)
    }
}

/// JSON-RPC 2.0 error object.
#[derive(Debug, Clone, PartialEq)]
pub struct JsonRpcError {
    pub code: i32,
    pub message: String,
    pub data: Option<Value>,
}

impl JsonRpcError {
    pub fn new(code: i32, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }

    pub fn with_data(mut self, data: Value) -> Self {
        self.data = Some(data);
        self
    }

    pub fn to_value(&self) -> Value {
        let mut object = Map::new();
        object.insert("code".to_string(), Value::from(self.code));
        object.insert("message".to_string(), Value::String(self.message.clone()));
        if let Some(data) = &self.data {
            object.insert("data".to_string(), data.clone());
        }
        Value::Object(object)
    }
}

/// JSON-RPC 2.0 response.
#[derive(Debug, Clone, PartialEq)]
pub struct JsonRpcResponse {
    pub jsonrpc: String,
    pub id: Option<Value>,
    pub result: Option<Value>,
    pub error: Option<JsonRpcError>,
}

impl JsonRpcResponse {
    pub fn success(id: Option<Value>, result: Value) -> Self {
        Self {
            jsonrpc: JSON_RPC_VERSION.to_string(),
            id,
            result: Some(result),
            error: None,
        }
    }

    pub fn failure(id: Option<Value>, error: JsonRpcError) -> Self {
        Self {
            jsonrpc: JSON_RPC_VERSION.to_string(),
            id,
            result: None,
            error: Some(error),
        }
    }

    pub fn to_value(&self) -> Value {
        let mut object = Map::new();
        object.insert("jsonrpc".to_string(), Value::String(self.jsonrpc.clone()));
        object.insert("id".to_string(), self.id.clone().unwrap_or(Value::Null));
        match (&self.result, &self.error) {
            (Some(result), _) => {
                object.insert("result".to_string(), result.clone());
            }
            (None, Some(error)) => {
                object.insert("error".to_string(), error.to_value());
            }
            (None, None) => {
                object.insert("result".to_string(), Value::Null);
            }
        }
        Value::Object(object)
    }
}

/// MW-DX request envelope carrying the protocol version.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcRequestEnvelope {
    pub protocol_version: String,
    pub request: JsonRpcRequest,
}

impl RpcRequestEnvelope {
    pub fn new(request: JsonRpcRequest) -> Self {
        Self {
            protocol_version: RPC_PROTOCOL_VERSION.to_string(),
            request,
        }
    }

    pub fn to_value(&self) -> Value {
        let mut object = Map::new();
        object.insert(
            "protocolVersion".to_string(),
            Value::String(self.protocol_version.clone()),
        );
        object.insert("request".to_string(), self.request.to_value());
        Value::Object(object)
    }

    pub fn from_value(value: &Value) -> Result<Self, JsonRpcError> {
        let object = expect_object(value).map_err(invalid_request)?;
        match object.get("protocolVersion").and_then(Value::as_str) {
            Some(RPC_PROTOCOL_VERSION) => {}
            Some(other) => {
                return Err(invalid_request(format!(
                    "protocolVersion mismatch: expected {}, got {}",
                    RPC_PROTOCOL_VERSION, other
                )))
            }
            None => return Err(invalid_request("protocolVersion must be a string")),
        }
        let request = object
            .get("request")
            .ok_or_else(|| invalid_request("request is required"))?;
        Ok(Self {
            protocol_version: RPC_PROTOCOL_VERSION.to_string(),
            request: JsonRpcRequest::from_value(request)?,
        })
    }
}

/// MW-DX response envelope carrying the protocol version.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcResponseEnvelope {
    pub protocol_version: String,
    pub response: JsonRpcResponse,
}

impl RpcResponseEnvelope {
    pub fn to_value(&self) -> Value {
        let mut object = Map::new();
        object.insert(
            "protocolVersion".to_string(),
            Value::String(self.protocol_version.clone()),
        );
        object.insert("response".to_string(), self.response.to_value());
        Value::Object(object)
    }

    /// Parse a response envelope, checking the protocol version before the
    /// response body so a version mismatch is reported as such.
    pub fn from_value(value: &Value) -> Result<Self, RpcTransportError> {
        let object = expect_object(value).map_err(|message| {
            RpcTransportError::new(RpcTransportErrorCode::InvalidResponse, message)
        })?;
        match object.get("protocolVersion") {
            Some(Value::String(version)) if version == RPC_PROTOCOL_VERSION => {}
            Some(other) => {
                return Err(RpcTransportError::new(
                    RpcTransportErrorCode::ProtocolMismatch,
                    format!(
                        "Protocol version mismatch: expected {}, got {}",
                        RPC_PROTOCOL_VERSION,
                        render_scalar(other)
                    ),
                ))
            }
            None => {
                return Err(RpcTransportError::new(
                    RpcTransportErrorCode::InvalidResponse,
                    "Invalid RPC response envelope: protocolVersion is required",
                ))
            }
        }
        let response = object.get("response").ok_or_else(|| {
            RpcTransportError::new(
                RpcTransportErrorCode::InvalidResponse,
                "Invalid RPC response envelope: response is required",
            )
        })?;
        let response_object = expect_object(response).map_err(|message| {
            RpcTransportError::new(RpcTransportErrorCode::InvalidResponse, message)
        })?;
        match response_object.get("jsonrpc").and_then(Value::as_str) {
            Some(JSON_RPC_VERSION) => {}
            _ => {
                return Err(RpcTransportError::new(
                    RpcTransportErrorCode::InvalidResponse,
                    "Invalid RPC response envelope: jsonrpc must be \"2.0\"",
                ))
            }
        }
        let id = response_object.get("id").cloned();
        let error = match response_object.get("error") {
            None | Some(Value::Null) => None,
            Some(error_value) => {
                let error_object = expect_object(error_value).map_err(|message| {
                    RpcTransportError::new(RpcTransportErrorCode::InvalidResponse, message)
                })?;
                let code = error_object
                    .get("code")
                    .and_then(Value::as_i64)
                    .ok_or_else(|| {
                        RpcTransportError::new(
                            RpcTransportErrorCode::InvalidResponse,
                            "Invalid RPC error: code must be an integer",
                        )
                    })?;
                let message = error_object
                    .get("message")
                    .and_then(Value::as_str)
                    .ok_or_else(|| {
                        RpcTransportError::new(
                            RpcTransportErrorCode::InvalidResponse,
                            "Invalid RPC error: message must be a string",
                        )
                    })?;
                Some(JsonRpcError {
                    code: code as i32,
                    message: message.to_string(),
                    data: error_object.get("data").cloned(),
                })
            }
        };
        let result = response_object.get("result").cloned();
        if error.is_some() && result.is_some() {
            return Err(RpcTransportError::new(
                RpcTransportErrorCode::InvalidResponse,
                "Invalid RPC response envelope: result and error are mutually exclusive",
            ));
        }
        Ok(Self {
            protocol_version: RPC_PROTOCOL_VERSION.to_string(),
            response: JsonRpcResponse {
                jsonrpc: JSON_RPC_VERSION.to_string(),
                id,
                result,
                error,
            },
        })
    }
}

/// Typed RPC transport error codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RpcTransportErrorCode {
    NetworkError,
    Timeout,
    Cancelled,
    InvalidResponse,
    LoopbackViolation,
    RemoteEndpointRejected,
    SerializationError,
    ProtocolMismatch,
    UnknownError,
}

impl RpcTransportErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            RpcTransportErrorCode::NetworkError => "NETWORK_ERROR",
            RpcTransportErrorCode::Timeout => "TIMEOUT",
            RpcTransportErrorCode::Cancelled => "CANCELLED",
            RpcTransportErrorCode::InvalidResponse => "INVALID_RESPONSE",
            RpcTransportErrorCode::LoopbackViolation => "LOOPBACK_VIOLATION",
            RpcTransportErrorCode::RemoteEndpointRejected => "REMOTE_ENDPOINT_REJECTED",
            RpcTransportErrorCode::SerializationError => "SERIALIZATION_ERROR",
            RpcTransportErrorCode::ProtocolMismatch => "PROTOCOL_MISMATCH",
            RpcTransportErrorCode::UnknownError => "UNKNOWN_ERROR",
        }
    }
}

impl std::fmt::Display for RpcTransportErrorCode {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Typed RPC transport error carrying request metadata.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcTransportError {
    pub code: RpcTransportErrorCode,
    pub message: String,
    pub status: Option<u16>,
    pub endpoint: Option<String>,
    pub method: Option<String>,
    pub request_id: Option<Value>,
    pub rpc_code: Option<i32>,
}

impl RpcTransportError {
    pub fn new(code: RpcTransportErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            status: None,
            endpoint: None,
            method: None,
            request_id: None,
            rpc_code: None,
        }
    }

    pub fn with_endpoint(mut self, endpoint: impl Into<String>) -> Self {
        self.endpoint = Some(endpoint.into());
        self
    }

    pub fn with_method(mut self, method: impl Into<String>) -> Self {
        self.method = Some(method.into());
        self
    }

    pub fn with_request_id(mut self, request_id: Value) -> Self {
        self.request_id = Some(request_id);
        self
    }

    pub fn with_status(mut self, status: u16) -> Self {
        self.status = Some(status);
        self
    }

    pub fn with_rpc_code(mut self, rpc_code: i32) -> Self {
        self.rpc_code = Some(rpc_code);
        self
    }
}

impl std::fmt::Display for RpcTransportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for RpcTransportError {}

/// HTTP status code to JSON-RPC error code mapping.
pub fn map_http_status_to_rpc_code(status: u16) -> i32 {
    match status {
        400 => -32600, // Invalid Request
        401 => -32001, // Unauthorized
        403 => -32003, // Forbidden
        404 => -32601, // Method Not Found
        405 => -32005, // Method Not Allowed
        408 => -32603, // Request Timeout
        429 => -32029, // Too Many Requests
        500 => -32603, // Internal Error
        502 => -32603, // Bad Gateway
        503 => -32603, // Service Unavailable
        504 => -32603, // Gateway Timeout
        _ => -32603,   // Internal Error
    }
}

/// Standard JSON-RPC error codes.
pub mod rpc_error_codes {
    pub const PARSE_ERROR: i32 = -32700;
    pub const INVALID_REQUEST: i32 = -32600;
    pub const METHOD_NOT_FOUND: i32 = -32601;
    pub const INVALID_PARAMS: i32 = -32602;
    pub const INTERNAL_ERROR: i32 = -32603;
    pub const SERVER_ERROR_MIN: i32 = -32099;
    pub const SERVER_ERROR_MAX: i32 = -32000;
}

/// Returns true when the code is a standard JSON-RPC error code.
pub fn is_rpc_error_code(code: i32) -> bool {
    matches!(
        code,
        rpc_error_codes::PARSE_ERROR
            | rpc_error_codes::INVALID_REQUEST
            | rpc_error_codes::METHOD_NOT_FOUND
            | rpc_error_codes::INVALID_PARAMS
            | rpc_error_codes::INTERNAL_ERROR
            | rpc_error_codes::SERVER_ERROR_MIN..=rpc_error_codes::SERVER_ERROR_MAX
    )
}

/// Parsed daemon endpoint.
#[derive(Debug, Clone, PartialEq)]
pub struct DaemonEndpoint {
    pub scheme: String,
    pub host: String,
    pub port: u16,
    pub path: String,
}

impl DaemonEndpoint {
    pub fn authority(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }

    pub fn rpc_path(&self) -> String {
        let base = self.path.trim_end_matches('/');
        format!("{}/rpc", base)
    }
}

/// Split an endpoint into scheme, host, port, and path.
pub fn parse_endpoint(endpoint: &str) -> Result<DaemonEndpoint, RpcTransportError> {
    let trimmed = endpoint.trim();
    if trimmed.is_empty() {
        return Err(RpcTransportError::new(
            RpcTransportErrorCode::InvalidResponse,
            "Endpoint must not be empty",
        ));
    }
    let (scheme, remainder) = trimmed.split_once("://").ok_or_else(|| {
        RpcTransportError::new(
            RpcTransportErrorCode::InvalidResponse,
            format!("Invalid daemon endpoint: {}", trimmed),
        )
    })?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err(RpcTransportError::new(
            RpcTransportErrorCode::InvalidResponse,
            format!("Unsupported protocol: {}", scheme),
        ));
    }
    let authority_and_path = remainder.split(['?', '#']).next().unwrap_or("");
    let (authority, path) = match authority_and_path.find('/') {
        Some(index) => (&authority_and_path[..index], &authority_and_path[index..]),
        None => (authority_and_path, ""),
    };
    if authority.contains('@') {
        return Err(RpcTransportError::new(
            RpcTransportErrorCode::InvalidResponse,
            "Credentials are not allowed in endpoint",
        ));
    }
    let (host, port) = split_authority(authority)?;
    Ok(DaemonEndpoint {
        scheme,
        host,
        port,
        path: path.to_string(),
    })
}

fn split_authority(authority: &str) -> Result<(String, u16), RpcTransportError> {
    if authority.is_empty() {
        return Err(RpcTransportError::new(
            RpcTransportErrorCode::InvalidResponse,
            "Endpoint host must not be empty",
        ));
    }
    if let Some(rest) = authority.strip_prefix('[') {
        let (host, after) = rest.split_once(']').ok_or_else(|| {
            RpcTransportError::new(
                RpcTransportErrorCode::InvalidResponse,
                "Invalid IPv6 endpoint authority",
            )
        })?;
        let port = match after.strip_prefix(':') {
            Some(port) => port.parse::<u16>().map_err(|_| {
                RpcTransportError::new(
                    RpcTransportErrorCode::InvalidResponse,
                    "Invalid endpoint port",
                )
            })?,
            None => 80,
        };
        return Ok((host.to_ascii_lowercase(), port));
    }
    match authority.rsplit_once(':') {
        Some((host, port)) => {
            let port = port.parse::<u16>().map_err(|_| {
                RpcTransportError::new(
                    RpcTransportErrorCode::InvalidResponse,
                    "Invalid endpoint port",
                )
            })?;
            Ok((host.to_ascii_lowercase(), port))
        }
        None => Ok((authority.to_ascii_lowercase(), 80)),
    }
}

/// Normalize a daemon endpoint: strip query, fragment, and trailing slash.
pub fn normalize_endpoint(endpoint: &str) -> Result<String, RpcTransportError> {
    let parsed = parse_endpoint(endpoint)?;
    let path = parsed.path.trim_end_matches('/');
    let normalized = format!("{}://{}{}{}", parsed.scheme, parsed.authority(), path, "");
    Ok(normalized)
}

/// Returns true when the endpoint host resolves to a loopback address.
pub fn is_loopback_endpoint(endpoint: &str) -> bool {
    let parsed = match parse_endpoint(endpoint) {
        Ok(parsed) => parsed,
        Err(_) => return false,
    };
    if parsed.host == "localhost" {
        return true;
    }
    match parsed.host.parse::<IpAddr>() {
        Ok(ip) => is_loopback_ip(ip),
        Err(_) => false,
    }
}

fn is_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => {
            if v6.is_loopback() {
                return true;
            }
            match v6.to_ipv4_mapped() {
                Some(mapped) => mapped.is_loopback(),
                None => false,
            }
        }
    }
}

/// Reject non-loopback endpoints unless the caller explicitly opted in.
pub fn validate_loopback(endpoint: &str, allow_remote: bool) -> Result<(), RpcTransportError> {
    if !is_loopback_endpoint(endpoint) && !allow_remote {
        return Err(RpcTransportError::new(
            RpcTransportErrorCode::LoopbackViolation,
            format!(
                "Remote endpoint rejected: {}. Only loopback endpoints are allowed unless allow_remote=true.",
                endpoint
            ),
        )
        .with_endpoint(endpoint));
    }
    Ok(())
}

/// RPC client configuration.
#[derive(Debug, Clone, PartialEq)]
pub struct RpcClientConfig {
    pub endpoint: String,
    pub timeout_ms: u64,
    pub allow_remote: bool,
}

impl Default for RpcClientConfig {
    fn default() -> Self {
        Self {
            endpoint: "http://127.0.0.1:4520".to_string(),
            timeout_ms: DEFAULT_RPC_TIMEOUT_MS,
            allow_remote: false,
        }
    }
}

/// Loopback-first JSON-RPC client.
#[derive(Debug)]
pub struct RpcClient {
    endpoint: DaemonEndpoint,
    config: RpcClientConfig,
    closed: Arc<AtomicBool>,
    request_counter: Arc<Mutex<u64>>,
}

impl RpcClient {
    pub fn new(config: RpcClientConfig) -> Result<Self, RpcTransportError> {
        let normalized = normalize_endpoint(&config.endpoint)?;
        validate_loopback(&normalized, config.allow_remote)?;
        let endpoint = parse_endpoint(&normalized)?;
        if endpoint.scheme != "http" {
            return Err(RpcTransportError::new(
                RpcTransportErrorCode::UnknownError,
                "The desktop RPC transport supports plain HTTP loopback endpoints only",
            )
            .with_endpoint(normalized));
        }
        Ok(Self {
            endpoint,
            config,
            closed: Arc::new(AtomicBool::new(false)),
            request_counter: Arc::new(Mutex::new(0)),
        })
    }

    pub fn endpoint(&self) -> &str {
        &self.config.endpoint
    }

    pub fn timeout_ms(&self) -> u64 {
        self.config.timeout_ms
    }

    /// Send a request using the configured timeout.
    pub fn request(
        &self,
        method: &str,
        params: Option<Value>,
    ) -> Result<RpcResponseEnvelope, RpcTransportError> {
        self.request_with_timeout(method, params, None)
    }

    /// Send a request with an explicit per-call timeout override.
    pub fn request_with_timeout(
        &self,
        method: &str,
        params: Option<Value>,
        timeout_ms: Option<u64>,
    ) -> Result<RpcResponseEnvelope, RpcTransportError> {
        self.request_cancellable(method, params, timeout_ms, None)
    }

    /// Send a request that can be cancelled cooperatively through `cancel`.
    pub fn request_cancellable(
        &self,
        method: &str,
        params: Option<Value>,
        timeout_ms: Option<u64>,
        cancel: Option<&AtomicBool>,
    ) -> Result<RpcResponseEnvelope, RpcTransportError> {
        if self.closed.load(Ordering::SeqCst) {
            return Err(RpcTransportError::new(
                RpcTransportErrorCode::Cancelled,
                "RPC client is closed",
            ));
        }
        if cancel
            .map(|flag| flag.load(Ordering::SeqCst))
            .unwrap_or(false)
        {
            return Err(RpcTransportError::new(
                RpcTransportErrorCode::Cancelled,
                "RPC request was cancelled",
            ));
        }

        let request_id = self.next_request_id();
        let timeout_ms = timeout_ms.unwrap_or(self.config.timeout_ms).max(1);
        let request = JsonRpcRequest {
            jsonrpc: JSON_RPC_VERSION.to_string(),
            id: Some(Value::String(request_id.clone())),
            method: method.to_string(),
            params,
        };
        let envelope = RpcRequestEnvelope::new(request);
        let body = serde_json::to_string(&envelope.to_value()).map_err(|error| {
            RpcTransportError::new(
                RpcTransportErrorCode::SerializationError,
                format!("Failed to serialize request: {}", error),
            )
            .with_endpoint(self.config.endpoint.clone())
            .with_method(method)
            .with_request_id(Value::String(request_id.clone()))
        })?;

        let response = self.exchange(&body, method, &request_id, timeout_ms, cancel)?;
        let envelope = RpcResponseEnvelope::from_value(&response).map_err(|error| {
            error
                .with_endpoint(self.config.endpoint.clone())
                .with_method(method)
                .with_request_id(Value::String(request_id.clone()))
        })?;

        let expected_id = Value::String(request_id.clone());
        if envelope.response.id.as_ref() != Some(&expected_id) {
            return Err(RpcTransportError::new(
                RpcTransportErrorCode::InvalidResponse,
                format!(
                    "Response ID mismatch: expected {}, got {}",
                    request_id,
                    envelope
                        .response
                        .id
                        .as_ref()
                        .map(render_scalar)
                        .unwrap_or_else(|| "null".to_string())
                ),
            )
            .with_endpoint(self.config.endpoint.clone())
            .with_method(method)
            .with_request_id(expected_id));
        }

        if let Some(error) = envelope.response.error {
            return Err(RpcTransportError::new(
                RpcTransportErrorCode::InvalidResponse,
                format!("RPC error {}: {}", error.code, error.message),
            )
            .with_endpoint(self.config.endpoint.clone())
            .with_method(method)
            .with_request_id(expected_id)
            .with_rpc_code(error.code));
        }

        Ok(envelope)
    }

    /// Send a notification (JSON-RPC id `null`).
    pub fn notify(&self, method: &str, params: Option<Value>) -> Result<(), RpcTransportError> {
        if self.closed.load(Ordering::SeqCst) {
            return Err(RpcTransportError::new(
                RpcTransportErrorCode::Cancelled,
                "RPC client is closed",
            ));
        }
        let request = JsonRpcRequest {
            jsonrpc: JSON_RPC_VERSION.to_string(),
            id: None,
            method: method.to_string(),
            params,
        };
        let envelope = RpcRequestEnvelope::new(request);
        let body = serde_json::to_string(&envelope.to_value()).map_err(|error| {
            RpcTransportError::new(
                RpcTransportErrorCode::SerializationError,
                format!("Failed to serialize notification: {}", error),
            )
            .with_endpoint(self.config.endpoint.clone())
            .with_method(method)
        })?;
        self.exchange(&body, method, "notification", self.config.timeout_ms, None)?;
        Ok(())
    }

    /// Close the client so pending and future calls fail with `CANCELLED`.
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    fn next_request_id(&self) -> String {
        let mut counter = self
            .request_counter
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        *counter += 1;
        format!("{}-{}", counter, std::process::id())
    }

    fn exchange(
        &self,
        body: &str,
        method: &str,
        request_id: &str,
        timeout_ms: u64,
        cancel: Option<&AtomicBool>,
    ) -> Result<Value, RpcTransportError> {
        let deadline = Instant::now() + Duration::from_millis(timeout_ms);
        let address = self.resolve_address(method, request_id)?;
        let remaining = remaining_duration(deadline, method, request_id)?;
        let mut stream = TcpStream::connect_timeout(&address, remaining).map_err(|error| {
            RpcTransportError::new(
                RpcTransportErrorCode::NetworkError,
                format!("Network error: {}", error),
            )
            .with_endpoint(self.config.endpoint.clone())
            .with_method(method)
            .with_request_id(Value::String(request_id.to_string()))
        })?;
        let poll = Duration::from_millis(SOCKET_POLL_INTERVAL_MS);
        let _ = stream.set_read_timeout(Some(poll));
        let _ = stream.set_write_timeout(Some(poll));

        let request = format!(
            "POST {} HTTP/1.1\r\nHost: {}\r\nContent-Type: application/json\r\nAccept: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            self.endpoint.rpc_path(),
            self.endpoint.authority(),
            body.as_bytes().len(),
            body
        );
        write_all_with_deadline(
            &mut stream,
            request.as_bytes(),
            deadline,
            cancel,
            method,
            request_id,
        )?;

        let raw = read_all_with_deadline(&mut stream, deadline, cancel, method, request_id)?;
        let (status, response_body) = split_http_response(&raw).map_err(|message| {
            RpcTransportError::new(RpcTransportErrorCode::InvalidResponse, message)
                .with_endpoint(self.config.endpoint.clone())
                .with_method(method)
                .with_request_id(Value::String(request_id.to_string()))
        })?;
        if !(200..300).contains(&status) {
            let rpc_code = map_http_status_to_rpc_code(status);
            let detail = String::from_utf8_lossy(&response_body).trim().to_string();
            let message = if detail.is_empty() {
                format!("HTTP {}", status)
            } else {
                format!("HTTP {}: {}", status, detail)
            };
            return Err(
                RpcTransportError::new(RpcTransportErrorCode::InvalidResponse, message)
                    .with_status(status)
                    .with_rpc_code(rpc_code)
                    .with_endpoint(self.config.endpoint.clone())
                    .with_method(method)
                    .with_request_id(Value::String(request_id.to_string())),
            );
        }
        let value: Value = serde_json::from_slice(&response_body).map_err(|error| {
            RpcTransportError::new(
                RpcTransportErrorCode::SerializationError,
                format!("Failed to parse JSON response: {}", error),
            )
            .with_endpoint(self.config.endpoint.clone())
            .with_method(method)
            .with_request_id(Value::String(request_id.to_string()))
        })?;
        Ok(value)
    }

    fn resolve_address(
        &self,
        method: &str,
        request_id: &str,
    ) -> Result<SocketAddr, RpcTransportError> {
        let host = self.endpoint.host.clone();
        let port = self.endpoint.port;
        let candidates: Vec<SocketAddr> = match host.parse::<IpAddr>() {
            Ok(ip) => vec![SocketAddr::new(ip, port)],
            Err(_) => (host.as_str(), port)
                .to_socket_addrs()
                .map_err(|error| {
                    RpcTransportError::new(
                        RpcTransportErrorCode::NetworkError,
                        format!("Network error: {}", error),
                    )
                    .with_endpoint(self.config.endpoint.clone())
                    .with_method(method)
                    .with_request_id(Value::String(request_id.to_string()))
                })?
                .collect(),
        };
        if candidates.is_empty() {
            return Err(RpcTransportError::new(
                RpcTransportErrorCode::NetworkError,
                "Network error: endpoint did not resolve to an address",
            )
            .with_endpoint(self.config.endpoint.clone())
            .with_method(method)
            .with_request_id(Value::String(request_id.to_string())));
        }
        for candidate in &candidates {
            if is_loopback_ip(candidate.ip()) {
                return Ok(*candidate);
            }
        }
        if !self.config.allow_remote {
            return Err(RpcTransportError::new(
                RpcTransportErrorCode::LoopbackViolation,
                format!(
                    "Remote endpoint rejected: {} resolved to a non-loopback address",
                    self.config.endpoint
                ),
            )
            .with_endpoint(self.config.endpoint.clone())
            .with_method(method)
            .with_request_id(Value::String(request_id.to_string())));
        }
        Ok(candidates[0])
    }
}

/// RPC method handler invoked by the server dispatcher.
pub trait RpcMethodHandler: Send + Sync {
    fn name(&self) -> &str;
    fn handle(&self, params: Option<Value>, cancel: Arc<AtomicBool>)
        -> Result<Value, JsonRpcError>;
}

/// Function-backed method handler.
pub struct FnMethodHandler<F> {
    name: String,
    handler: F,
}

impl<F> FnMethodHandler<F>
where
    F: Fn(Option<Value>, Arc<AtomicBool>) -> Result<Value, JsonRpcError> + Send + Sync + 'static,
{
    pub fn new(name: impl Into<String>, handler: F) -> Self {
        Self {
            name: name.into(),
            handler,
        }
    }
}

impl<F> RpcMethodHandler for FnMethodHandler<F>
where
    F: Fn(Option<Value>, Arc<AtomicBool>) -> Result<Value, JsonRpcError> + Send + Sync + 'static,
{
    fn name(&self) -> &str {
        &self.name
    }

    fn handle(
        &self,
        params: Option<Value>,
        cancel: Arc<AtomicBool>,
    ) -> Result<Value, JsonRpcError> {
        (self.handler)(params, cancel)
    }
}

/// Build a function-backed method handler.
pub fn method<F>(name: impl Into<String>, handler: F) -> FnMethodHandler<F>
where
    F: Fn(Option<Value>, Arc<AtomicBool>) -> Result<Value, JsonRpcError> + Send + Sync + 'static,
{
    FnMethodHandler::new(name, handler)
}

/// Loopback-first JSON-RPC server dispatcher.
pub struct RpcServer {
    endpoint: String,
    timeout_ms: u64,
    methods: Arc<Mutex<HashMap<String, Arc<dyn RpcMethodHandler>>>>,
    running: Arc<AtomicBool>,
}

impl RpcServer {
    pub fn new(
        endpoint: &str,
        timeout_ms: Option<u64>,
        allow_remote: bool,
    ) -> Result<Self, RpcTransportError> {
        let normalized = normalize_endpoint(endpoint)?;
        validate_loopback(&normalized, allow_remote)?;
        Ok(Self {
            endpoint: normalized,
            timeout_ms: timeout_ms.unwrap_or(DEFAULT_RPC_TIMEOUT_MS),
            methods: Arc::new(Mutex::new(HashMap::new())),
            running: Arc::new(AtomicBool::new(false)),
        })
    }

    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }

    pub fn timeout_ms(&self) -> u64 {
        self.timeout_ms
    }

    pub fn register(&self, handler: Arc<dyn RpcMethodHandler>) {
        let mut methods = self
            .methods
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        methods.insert(handler.name().to_string(), handler);
    }

    pub fn unregister(&self, method: &str) {
        let mut methods = self
            .methods
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        methods.remove(method);
    }

    pub fn start(&self) {
        self.running.store(true, Ordering::SeqCst);
    }

    pub fn stop(&self) {
        self.running.store(false, Ordering::SeqCst);
        let mut methods = self
            .methods
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        methods.clear();
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    /// Dispatch a request envelope with the configured bounded timeout.
    pub fn handle_envelope(&self, envelope: &Value) -> JsonRpcResponse {
        self.handle_envelope_with_cancel(envelope, None)
    }

    /// Dispatch a request envelope with an explicit cancellation token.
    pub fn handle_envelope_with_cancel(
        &self,
        envelope: &Value,
        cancel: Option<&AtomicBool>,
    ) -> JsonRpcResponse {
        let request = match RpcRequestEnvelope::from_value(envelope) {
            Ok(envelope) => envelope.request,
            Err(error) => {
                return JsonRpcResponse::failure(
                    envelope
                        .get("request")
                        .and_then(|request| request.get("id"))
                        .cloned(),
                    error,
                )
            }
        };
        self.handle_request_with_cancel(request, cancel)
    }

    /// Dispatch a validated request with the configured bounded timeout.
    pub fn handle_request(&self, request: JsonRpcRequest) -> JsonRpcResponse {
        self.handle_request_with_cancel(request, None)
    }

    /// Dispatch a validated request with an explicit cancellation token.
    ///
    /// The handler runs on a worker thread so the server can enforce a hard
    /// deadline even when a handler ignores cancellation.
    pub fn handle_request_with_cancel(
        &self,
        request: JsonRpcRequest,
        cancel: Option<&AtomicBool>,
    ) -> JsonRpcResponse {
        let id = request.id.clone();
        let method_name = request.method.clone();
        let handler = {
            let methods = self
                .methods
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            methods.get(&method_name).cloned()
        };
        let handler = match handler {
            Some(handler) => handler,
            None => {
                return JsonRpcResponse::failure(
                    id,
                    JsonRpcError::new(rpc_error_codes::METHOD_NOT_FOUND, "Method not found"),
                )
            }
        };

        let cancel_flag = Arc::new(AtomicBool::new(false));
        let (sender, receiver) = mpsc::channel::<Result<Value, JsonRpcError>>();
        let worker_cancel = Arc::clone(&cancel_flag);
        let worker_params = request.params.clone();
        std::thread::spawn(move || {
            let outcome = handler.handle(worker_params, Arc::clone(&worker_cancel));
            let _ = sender.send(outcome);
        });

        let deadline = Instant::now() + Duration::from_millis(self.timeout_ms);
        let poll = Duration::from_millis(10);
        loop {
            if cancel
                .map(|flag| flag.load(Ordering::SeqCst))
                .unwrap_or(false)
            {
                cancel_flag.store(true, Ordering::SeqCst);
                return JsonRpcResponse::failure(
                    id,
                    JsonRpcError::new(rpc_error_codes::INTERNAL_ERROR, "Request cancelled"),
                );
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                cancel_flag.store(true, Ordering::SeqCst);
                return JsonRpcResponse::failure(
                    id,
                    JsonRpcError::new(
                        rpc_error_codes::INTERNAL_ERROR,
                        format!("Request timed out after {}ms", self.timeout_ms),
                    ),
                );
            }
            match receiver.recv_timeout(remaining.min(poll)) {
                Ok(Ok(result)) => return JsonRpcResponse::success(id, result),
                Ok(Err(error)) => return JsonRpcResponse::failure(id, error),
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return JsonRpcResponse::failure(
                        id,
                        JsonRpcError::new(rpc_error_codes::INTERNAL_ERROR, "Handler disconnected"),
                    )
                }
            }
        }
    }
}

/// Capability declaration for the RPC transport.
pub const RPC_CAPABILITY_DECLARATION: &str = r#"{
  "protocolVersion": "2025.12",
  "id": "mw-dx.rpc",
  "name": "rpc",
  "moduleId": "mw-dx.core",
  "description": "Bounded timeout JSON-RPC 2.0 client/server with typed validation, HTTP status mapping, cancellation, loopback guard, and no implicit remote endpoints.",
  "provides": ["core.rpc.client", "core.rpc.server"],
  "requires": ["core.daemon.discovery"],
  "requiresDaemon": []
}"#;

fn expect_object(value: &Value) -> Result<&Map<String, Value>, String> {
    match value {
        Value::Object(object) => Ok(object),
        _ => Err("expected a JSON object".to_string()),
    }
}

fn invalid_request(message: impl Into<String>) -> JsonRpcError {
    JsonRpcError::new(rpc_error_codes::INVALID_REQUEST, message)
}

fn render_scalar(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => "null".to_string(),
        other => other.to_string(),
    }
}

fn remaining_duration(
    deadline: Instant,
    method: &str,
    request_id: &str,
) -> Result<Duration, RpcTransportError> {
    let now = Instant::now();
    if now >= deadline {
        return Err(RpcTransportError::new(
            RpcTransportErrorCode::Timeout,
            "RPC request timed out",
        )
        .with_method(method)
        .with_request_id(Value::String(request_id.to_string())));
    }
    Ok(deadline - now)
}

fn cancellation_error(method: &str, request_id: &str, closed: bool) -> RpcTransportError {
    let message = if closed {
        "RPC client is closed"
    } else {
        "RPC request was cancelled"
    };
    RpcTransportError::new(RpcTransportErrorCode::Cancelled, message)
        .with_method(method)
        .with_request_id(Value::String(request_id.to_string()))
}

fn write_all_with_deadline(
    stream: &mut TcpStream,
    bytes: &[u8],
    deadline: Instant,
    cancel: Option<&AtomicBool>,
    method: &str,
    request_id: &str,
) -> Result<(), RpcTransportError> {
    let mut written = 0usize;
    while written < bytes.len() {
        if cancel
            .map(|flag| flag.load(Ordering::SeqCst))
            .unwrap_or(false)
        {
            return Err(cancellation_error(method, request_id, false));
        }
        let remaining = remaining_duration(deadline, method, request_id)?;
        if remaining.is_zero() {
            return Err(RpcTransportError::new(
                RpcTransportErrorCode::Timeout,
                "RPC request timed out",
            )
            .with_method(method)
            .with_request_id(Value::String(request_id.to_string())));
        }
        match stream.write(&bytes[written..]) {
            Ok(0) => {
                return Err(RpcTransportError::new(
                    RpcTransportErrorCode::NetworkError,
                    "Network error: connection closed while sending request",
                )
                .with_method(method)
                .with_request_id(Value::String(request_id.to_string())))
            }
            Ok(count) => written += count,
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                continue
            }
            Err(error) => {
                return Err(RpcTransportError::new(
                    RpcTransportErrorCode::NetworkError,
                    format!("Network error: {}", error),
                )
                .with_method(method)
                .with_request_id(Value::String(request_id.to_string())))
            }
        }
    }
    let _ = stream.flush();
    Ok(())
}

fn read_all_with_deadline(
    stream: &mut TcpStream,
    deadline: Instant,
    cancel: Option<&AtomicBool>,
    method: &str,
    request_id: &str,
) -> Result<Vec<u8>, RpcTransportError> {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if cancel
            .map(|flag| flag.load(Ordering::SeqCst))
            .unwrap_or(false)
        {
            return Err(cancellation_error(method, request_id, false));
        }
        let remaining = remaining_duration(deadline, method, request_id)?;
        if remaining.is_zero() {
            return Err(RpcTransportError::new(
                RpcTransportErrorCode::Timeout,
                "RPC request timed out",
            )
            .with_method(method)
            .with_request_id(Value::String(request_id.to_string())));
        }
        match stream.read(&mut chunk) {
            Ok(0) => return Ok(buffer),
            Ok(count) => buffer.extend_from_slice(&chunk[..count]),
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) =>
            {
                continue
            }
            Err(error) => {
                return Err(RpcTransportError::new(
                    RpcTransportErrorCode::NetworkError,
                    format!("Network error: {}", error),
                )
                .with_method(method)
                .with_request_id(Value::String(request_id.to_string())))
            }
        }
    }
}

fn split_http_response(raw: &[u8]) -> Result<(u16, Vec<u8>), String> {
    let separator = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or_else(|| "Malformed HTTP response: missing header separator".to_string())?;
    let headers = String::from_utf8_lossy(&raw[..separator]);
    let body = raw[separator + 4..].to_vec();
    let status_line = headers
        .lines()
        .next()
        .ok_or_else(|| "Malformed HTTP response: missing status line".to_string())?;
    let mut parts = status_line.split_whitespace();
    let version = parts.next().unwrap_or("");
    if !version.starts_with("HTTP/") {
        return Err("Malformed HTTP response: invalid status line".to_string());
    }
    let status = parts
        .next()
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| "Malformed HTTP response: invalid status code".to_string())?;
    Ok((status, body))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn test_server() -> RpcServer {
        let server = RpcServer::new("http://127.0.0.1:4520", Some(200), false).unwrap();
        server.start();
        server
    }

    #[test]
    fn test_protocol_constants() {
        assert_eq!(JSON_RPC_VERSION, "2.0");
        assert_eq!(RPC_PROTOCOL_VERSION, "2025.12");
    }

    #[test]
    fn test_loopback_validation() {
        assert!(is_loopback_endpoint("http://127.0.0.1:4520"));
        assert!(is_loopback_endpoint("http://127.0.0.2:4520"));
        assert!(is_loopback_endpoint("http://localhost:4520"));
        assert!(is_loopback_endpoint("http://[::1]:4520"));
        assert!(is_loopback_endpoint("http://[::ffff:127.0.0.1]:4520"));
        assert!(is_loopback_endpoint("https://127.0.0.1:4520"));

        assert!(!is_loopback_endpoint("https://api.example.com"));
        assert!(!is_loopback_endpoint("http://192.168.1.100:4520"));
        assert!(!is_loopback_endpoint("http://10.0.0.1:4520"));
        assert!(!is_loopback_endpoint("not-a-url"));
    }

    #[test]
    fn test_loopback_guard() {
        assert!(validate_loopback("http://127.0.0.1:4520", false).is_ok());
        assert!(validate_loopback("http://localhost:4520", false).is_ok());
        assert!(validate_loopback("https://api.example.com", false).is_err());
        assert!(validate_loopback("https://api.example.com", true).is_ok());
    }

    #[test]
    fn test_normalize_endpoint() {
        assert_eq!(
            normalize_endpoint("http://127.0.0.1:4520/api/v1?foo=bar#section").unwrap(),
            "http://127.0.0.1:4520/api/v1"
        );
        assert_eq!(
            normalize_endpoint("http://127.0.0.1:4520/").unwrap(),
            "http://127.0.0.1:4520"
        );
        assert!(normalize_endpoint("").is_err());
        assert!(normalize_endpoint("ftp://example.com").is_err());
        assert!(normalize_endpoint("http://user:pass@127.0.0.1:4520").is_err());
    }

    #[test]
    fn test_http_status_mapping() {
        assert_eq!(map_http_status_to_rpc_code(400), -32600);
        assert_eq!(map_http_status_to_rpc_code(404), -32601);
        assert_eq!(map_http_status_to_rpc_code(408), -32603);
        assert_eq!(map_http_status_to_rpc_code(500), -32603);
        assert_eq!(map_http_status_to_rpc_code(503), -32603);
        assert_eq!(map_http_status_to_rpc_code(999), -32603);
    }

    #[test]
    fn test_rpc_error_codes() {
        assert!(is_rpc_error_code(-32700));
        assert!(is_rpc_error_code(-32600));
        assert!(is_rpc_error_code(-32601));
        assert!(is_rpc_error_code(-32602));
        assert!(is_rpc_error_code(-32603));
        assert!(is_rpc_error_code(-32000));
        assert!(is_rpc_error_code(-32099));
        assert!(!is_rpc_error_code(123));
        assert!(!is_rpc_error_code(-33000));
    }

    #[test]
    fn test_transport_error_creation() {
        let error = RpcTransportError::new(RpcTransportErrorCode::Timeout, "Request timed out")
            .with_endpoint("http://127.0.0.1:4520")
            .with_method("test.method")
            .with_request_id(json!(123))
            .with_status(408);

        assert_eq!(error.code, RpcTransportErrorCode::Timeout);
        assert_eq!(error.message, "Request timed out");
        assert_eq!(error.endpoint, Some("http://127.0.0.1:4520".to_string()));
        assert_eq!(error.method, Some("test.method".to_string()));
        assert_eq!(error.request_id, Some(json!(123)));
        assert_eq!(error.status, Some(408));
    }

    #[test]
    fn test_request_validation() {
        let request = JsonRpcRequest::from_value(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "echo",
            "params": { "msg": "hello" }
        }))
        .unwrap();
        assert_eq!(request.method, "echo");
        assert_eq!(request.params, Some(json!({ "msg": "hello" })));

        let invalid =
            JsonRpcRequest::from_value(&json!({ "jsonrpc": "1.0", "id": 1, "method": "x" }));
        assert_eq!(invalid.unwrap_err().code, rpc_error_codes::INVALID_REQUEST);
    }

    #[test]
    fn test_protocol_mismatch_precedes_envelope_parse() {
        let error = RpcResponseEnvelope::from_value(&json!({
            "protocolVersion": "1.0",
            "response": { "jsonrpc": "2.0", "id": 1, "result": {} }
        }))
        .unwrap_err();
        assert_eq!(error.code, RpcTransportErrorCode::ProtocolMismatch);
    }

    #[test]
    fn test_server_registration() {
        let server = test_server();
        server.register(Arc::new(method("echo", |params, _cancel| {
            Ok(params.unwrap_or_else(|| json!({})))
        })));

        let response = server.handle_request(JsonRpcRequest {
            jsonrpc: "2.0".to_string(),
            id: Some(json!(1)),
            method: "echo".to_string(),
            params: Some(json!({ "msg": "hello" })),
        });
        assert_eq!(response.id, Some(json!(1)));
        assert_eq!(response.result, Some(json!({ "msg": "hello" })));
        server.stop();
    }

    #[test]
    fn test_server_unknown_method() {
        let server = test_server();
        let response = server.handle_request(JsonRpcRequest {
            jsonrpc: "2.0".to_string(),
            id: Some(json!(1)),
            method: "unknown".to_string(),
            params: None,
        });
        assert_eq!(
            response.error.as_ref().unwrap().code,
            rpc_error_codes::METHOD_NOT_FOUND
        );
        server.stop();
    }

    #[test]
    fn test_server_handler_error() {
        let server = test_server();
        server.register(Arc::new(method("error", |_params, _cancel| {
            Err(JsonRpcError::new(-32000, "Custom error"))
        })));
        let response = server.handle_request(JsonRpcRequest {
            jsonrpc: "2.0".to_string(),
            id: Some(json!(1)),
            method: "error".to_string(),
            params: None,
        });
        assert_eq!(response.error.as_ref().unwrap().code, -32000);
        assert_eq!(response.error.as_ref().unwrap().message, "Custom error");
        server.stop();
    }

    #[test]
    fn test_server_timeout_cancels_handler() {
        let server = RpcServer::new("http://127.0.0.1:4520", Some(50), false).unwrap();
        server.start();
        server.register(Arc::new(method("slow", |_params, cancel| {
            std::thread::sleep(Duration::from_millis(400));
            if cancel.load(Ordering::SeqCst) {
                return Err(JsonRpcError::new(
                    rpc_error_codes::INTERNAL_ERROR,
                    "Request cancelled",
                ));
            }
            Ok(json!({ "done": true }))
        })));
        let response = server.handle_request(JsonRpcRequest {
            jsonrpc: "2.0".to_string(),
            id: Some(json!(1)),
            method: "slow".to_string(),
            params: None,
        });
        let error = response.error.expect("timeout must produce an error");
        assert_eq!(error.code, rpc_error_codes::INTERNAL_ERROR);
        assert!(error.message.contains("timed out"));
        server.stop();
    }

    #[test]
    fn test_client_closed_rejects_requests() {
        let client = RpcClient::new(RpcClientConfig {
            endpoint: "http://127.0.0.1:4520".to_string(),
            timeout_ms: 100,
            allow_remote: false,
        })
        .unwrap();
        client.close();
        let error = client.request("echo", None).unwrap_err();
        assert_eq!(error.code, RpcTransportErrorCode::Cancelled);
        assert_eq!(error.message, "RPC client is closed");
    }

    #[test]
    fn test_client_rejects_remote_endpoint() {
        let error = RpcClient::new(RpcClientConfig {
            endpoint: "https://api.example.com".to_string(),
            timeout_ms: 100,
            allow_remote: false,
        })
        .unwrap_err();
        assert_eq!(error.code, RpcTransportErrorCode::LoopbackViolation);
    }

    fn read_http_request(stream: &mut std::net::TcpStream) -> Vec<u8> {
        let mut buffer = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            let count = stream.read(&mut chunk).expect("fixture must read request");
            if count == 0 {
                break;
            }
            buffer.extend_from_slice(&chunk[..count]);
            let Some(separator) = buffer.windows(4).position(|w| w == b"\r\n\r\n") else {
                continue;
            };
            let headers = String::from_utf8_lossy(&buffer[..separator]).to_ascii_lowercase();
            let expected: usize = headers
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    (name.trim() == "content-length")
                        .then(|| value.trim().parse::<usize>().ok())
                        .flatten()
                })
                .unwrap_or(0);
            if buffer.len() >= separator + 4 + expected {
                break;
            }
        }
        buffer
    }

    fn write_http_response(stream: &mut std::net::TcpStream, status: &str, body: &str) {
        let response = format!(
            "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            status,
            body.as_bytes().len(),
            body
        );
        let _ = stream.write_all(response.as_bytes());
        let _ = stream.flush();
    }

    fn spawn_http_fixture(body: &'static str, delay_ms: u64, status: &'static str) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = read_http_request(&mut stream);
                std::thread::sleep(Duration::from_millis(delay_ms));
                write_http_response(&mut stream, status, body);
            }
        });
        address
    }

    #[test]
    fn test_client_round_trip_and_status_mapping() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let request = read_http_request(&mut stream);
                let separator = request.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
                let payload: Value = serde_json::from_slice(&request[separator + 4..]).unwrap();
                let id = payload
                    .get("request")
                    .and_then(|request| request.get("id"))
                    .cloned()
                    .unwrap_or(Value::Null);
                let body = json!({
                    "protocolVersion": RPC_PROTOCOL_VERSION,
                    "response": { "jsonrpc": JSON_RPC_VERSION, "id": id, "result": { "ok": true } }
                })
                .to_string();
                write_http_response(&mut stream, "200 OK", &body);
            }
        });
        let client = RpcClient::new(RpcClientConfig {
            endpoint: format!("http://{}", address),
            timeout_ms: 2000,
            allow_remote: false,
        })
        .unwrap();
        let envelope = client.request("echo", Some(json!({}))).unwrap();
        assert_eq!(envelope.protocol_version, RPC_PROTOCOL_VERSION);
        assert!(envelope.response.result.is_some());
    }

    #[test]
    fn test_client_http_404_maps_to_rpc_code() {
        let address = spawn_http_fixture("not found", 0, "404 Not Found");
        let client = RpcClient::new(RpcClientConfig {
            endpoint: format!("http://{}", address),
            timeout_ms: 2000,
            allow_remote: false,
        })
        .unwrap();
        let error = client.request("missing", None).unwrap_err();
        assert_eq!(error.code, RpcTransportErrorCode::InvalidResponse);
        assert_eq!(error.status, Some(404));
        assert_eq!(error.rpc_code, Some(-32601));
    }

    #[test]
    fn test_client_timeout_is_bounded() {
        let address = spawn_http_fixture("{}", 500, "200 OK");
        let client = RpcClient::new(RpcClientConfig {
            endpoint: format!("http://{}", address),
            timeout_ms: 100,
            allow_remote: false,
        })
        .unwrap();
        let error = client.request("slow", None).unwrap_err();
        assert_eq!(error.code, RpcTransportErrorCode::Timeout);
    }

    #[test]
    fn test_client_cancellation_is_typed() {
        let address = spawn_http_fixture("{}", 500, "200 OK");
        let client = RpcClient::new(RpcClientConfig {
            endpoint: format!("http://{}", address),
            timeout_ms: 5000,
            allow_remote: false,
        })
        .unwrap();
        let cancel = AtomicBool::new(false);
        let flag = Arc::new(AtomicBool::new(false));
        let setter = Arc::clone(&flag);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            setter.store(true, Ordering::SeqCst);
        });
        cancel.store(false, Ordering::SeqCst);
        let error = client
            .request_cancellable("slow", None, Some(5000), Some(&flag))
            .unwrap_err();
        assert_eq!(error.code, RpcTransportErrorCode::Cancelled);
        assert_eq!(error.message, "RPC request was cancelled");
    }
}
