// Global variables
const CPU_URL = "https://192.168.0.1/api/jsonrpc";
const DB_NAME = '"DataFromWeb"';
const VAR_BOOL = "TagBool";
const VAR_INT = "TagInt";

let requestCounter = 1;
let sessionToken = "";

// Login function
function Login(){
    // Get data
    let user = document.getElementById("username").value;
    let password = document.getElementById("password").value;
    // Build request
    let request = JSON.stringify({
        "jsonrpc": "2.0",
        "method": "Api.Login",
        "params": {
            "user": user, 
            "password": password
        },
        "id": requestCounter++
    });
    console.log("Login request", request);

    // Send request
    $.post({
        url: CPU_URL,
        data: request,
        success: function(data) {
            let parsed = JSON.parse(data);
            sessionToken = parsed.result.token;
            console.log("Login response", data);
            document.getElementById("token").textContent = "Token: "+ sessionToken;
            document.getElementById("controlPanel").style.display = "block";
        },
        error: function(xhr, status, error) {
            alert("Login fail");
            console.error("Error:", status, error);
        },    
        dataType: "text",
        contentType: "application/json" });
}

// Logout function
function Logout(){
    // Build request
    let request = JSON.stringify({
        "jsonrpc": "2.0",
        "method": "Api.Logout",
        "id": requestCounter++
    });
    console.log("Logout request", request);

    // Send request
    $.post({
        url: CPU_URL,
        data: request,
        success: function(data) {
            let parsed = JSON.parse(data);
            sessionToken = parsed.result.token;
            console.log("Logout response", data);
            document.getElementById("token").textContent = "";
            document.getElementById("controlPanel").style.display = "none";
        },
        error: function(xhr, status, error) {
            alert("Logout fail");
            console.error("Error:", status, error);
        },    
        dataType: "text",
        contentType: "application/json" });
}

// Read PLC Variable: TagBool
function ReadPLCVariableBool(){
    // Build request
    let request = JSON.stringify({
        "jsonrpc": "2.0",
        "method": "PlcProgram.Read",
        "params": { var: `${DB_NAME}.${VAR_BOOL}`, mode: "simple" },
        "id": requestCounter++
    });
    console.log("ReadPLCVariableBool request", request);

    // Send request
    $.post({
        url: CPU_URL,
        data: request,
        success: function(data) {
            let parsed = JSON.parse(data);
            let variableValue = parsed.result;
            console.log("ReadPLCVariableBool response", data);
            document.getElementById("TagBool").textContent = variableValue;
        },
        headers: {"X-Auth-Token": sessionToken },
        dataType: "text",
        contentType: "application/json" });
}

//Write PLC Variable: TagBool
function WritePLCVariableBool(value){
    
    // Build request
    let request = JSON.stringify({
        "jsonrpc": "2.0",
        "method": "PlcProgram.Write",
        "params": { 
            var: `${DB_NAME}.${VAR_BOOL}`, 
            mode: "simple", 
            value: value },
        "id": requestCounter++
    });
    console.log("WritePLCVariableBool request", request);

    // Send request
    $.post({
        url: CPU_URL,
        data: request,
        success: function(data) {
            console.log("WritePLCVariableBool response", data);
            ReadPLCVariableBool();
        },
        headers: {"X-Auth-Token": sessionToken },
        dataType: "text",
        contentType: "application/json" });
}

//Read PLC Variable: TagInt
function ReadPLCVariableInt(){ 
    // Build request
    let request = JSON.stringify({
        "jsonrpc": "2.0",
        "method": "PlcProgram.Read",
        "params": { var: `${DB_NAME}.${VAR_INT}`, mode: "simple" },
        "id": requestCounter++
    });
    console.log("ReadPLCVariableInt request", request);

    // Send request
    $.post({
        url: CPU_URL,
        data: request,
        success: function(data) {
            let parsed = JSON.parse(data);
            let variableValue = parsed.result;
            console.log("ReadPLCVariableInt response", data);
            document.getElementById("TagInt").textContent = variableValue;
        },
        headers: {"X-Auth-Token": sessionToken },
        dataType: "text",
        contentType: "application/json" });
}

//Write PLC Variable: TagInt
function WritePLCVariableInt(valueInput){
    let value = parseInt(valueInput);
    // Build request
    let request = JSON.stringify({
        "jsonrpc": "2.0",
        "method": "PlcProgram.Write",
        "params": { var: `${DB_NAME}.${VAR_INT}`, mode: "simple", value: value },
        "id": requestCounter++
    });
    console.log("WritePLCVariableInt request", request);

    // Send request
    $.post({
        url: CPU_URL,
        data: request,
        success: function(data) {
            console.log("WritePLCVariableInt response", data);
            ReadPLCVariableInt();
        },
        headers: {"X-Auth-Token": sessionToken },
        dataType: "text",
        contentType: "application/json" });
}

//Add +1 to TagInt
function Add(){

    let newValue = parseInt(document.getElementById("TagInt").textContent) + 1;
    WritePLCVariableInt(newValue);
}

//Subtract -1 to TagInt
function Subtract(){

    let newValue = parseInt(document.getElementById("TagInt").textContent) -1 ;
    WritePLCVariableInt(newValue);
}
